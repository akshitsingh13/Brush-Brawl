import { randomUUID } from 'node:crypto';
import {
  IN_ROUND_ALLOWED_STATUSES,
  roundEndedPayloadSchema,
  SOCKET_EVENTS,
  type RoundEndedPayload,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  lockRoomForUpdate,
} from '../rooms/room.helpers.js';

export type MatchTimerPrismaClient = Pick<
  PrismaClient,
  'room' | 'match' | 'round' | '$transaction'
>;

export interface ScheduleRoundTimerParams {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly roundNumber: number;
  readonly startedAt: Date;
  readonly endsAt: Date;
}

export interface RoundExpiredContext {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly roundNumber: number;
  readonly isSuddenDeath: boolean;
  readonly startedAt: Date;
  readonly endsAt: Date;
  readonly expiredAt: Date;
  readonly roundEnded: RoundEndedPayload;
}

export interface MatchTimerDeps {
  prisma?: MatchTimerPrismaClient;
  io?: TypedSocketServer;
  now?: () => Date;
  onRoundExpired?: (context: RoundExpiredContext) => void | Promise<void>;
}

interface ActiveRoundTimerEntry {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly roundNumber: number;
  readonly token: string;
  readonly generation: number;
  readonly startedAtMs: number;
  readonly endsAtMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface ScheduleRoundTimerResult {
  readonly scheduled: boolean;
  readonly token: string;
  readonly generation: number;
  readonly endsAtMs: number;
}

const IN_ROUND_STATUS_SET = new Set<string>(IN_ROUND_ALLOWED_STATUSES);

function assertNonEmpty(value: string, label: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} is required.`);
  }
}

/**
 * Server-authoritative round timer coordinator.
 * Schedules round deadlines from persisted Round.startedAt / Round.endsAt,
 * serializes expiry checks per room, and invalidates stale/cancelled timers.
 */
export class MatchTimerService {
  private readonly activeTimers = new Map<string, ActiveRoundTimerEntry>();
  private readonly generationByRoom = new Map<string, number>();
  private readonly roomLocks = new Map<string, Promise<void>>();
  private readonly expiredRoundIds = new Set<string>();
  private readonly roundIdsByRoom = new Map<string, Set<string>>();
  private isShuttingDown = false;

  async runWithRoomLock<T>(roomId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.roomLocks.get(roomId);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous ? previous.then(() => gate) : gate;
    this.roomLocks.set(roomId, chained);

    if (previous) {
      await previous;
    }
    try {
      return await task();
    } finally {
      release();
      if (this.roomLocks.get(roomId) === chained) {
        this.roomLocks.delete(roomId);
      }
    }
  }

  hasActiveTimer(roomId: string, roundId?: string): boolean {
    const entry = this.activeTimers.get(roomId);
    if (!entry) {
      return false;
    }
    return roundId === undefined || entry.roundId === roundId;
  }

  getActiveTimer(roomId: string): {
    matchId: string;
    roundId: string;
    roundNumber: number;
    generation: number;
    startedAtMs: number;
    endsAtMs: number;
  } | null {
    const entry = this.activeTimers.get(roomId);
    if (!entry) {
      return null;
    }
    return {
      matchId: entry.matchId,
      roundId: entry.roundId,
      roundNumber: entry.roundNumber,
      generation: entry.generation,
      startedAtMs: entry.startedAtMs,
      endsAtMs: entry.endsAtMs,
    };
  }

  scheduleRoundTimer(
    params: ScheduleRoundTimerParams,
    deps: MatchTimerDeps = {},
  ): ScheduleRoundTimerResult {
    assertNonEmpty(params.roomId, 'roomId');
    assertNonEmpty(params.matchId, 'matchId');
    assertNonEmpty(params.roundId, 'roundId');
    if (!Number.isInteger(params.roundNumber) || params.roundNumber < 1) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Invalid roundNumber (${params.roundNumber}).`,
      );
    }
    const startedAtMs = params.startedAt.getTime();
    const endsAtMs = params.endsAt.getTime();
    if (
      !Number.isFinite(startedAtMs) ||
      !Number.isFinite(endsAtMs) ||
      endsAtMs < startedAtMs
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Round timer requires valid startedAt and endsAt timestamps.',
      );
    }
    if (this.isShuttingDown) {
      throw new AppError(409, 'CONFLICT', 'Server is shutting down.');
    }

    const existing = this.activeTimers.get(params.roomId);
    if (existing) {
      if (existing.roundId === params.roundId) {
        return {
          scheduled: false,
          token: existing.token,
          generation: existing.generation,
          endsAtMs: existing.endsAtMs,
        };
      }
      clearTimeout(existing.timer);
      this.activeTimers.delete(params.roomId);
    }

    const now = deps.now ? deps.now() : new Date();
    const delayMs = Math.max(0, endsAtMs - now.getTime());
    const generation = (this.generationByRoom.get(params.roomId) ?? 0) + 1;
    this.generationByRoom.set(params.roomId, generation);
    const token = randomUUID();

    let roomRounds = this.roundIdsByRoom.get(params.roomId);
    if (!roomRounds) {
      roomRounds = new Set<string>();
      this.roundIdsByRoom.set(params.roomId, roomRounds);
    }
    roomRounds.add(params.roundId);

    const timer = setTimeout(() => {
      void this.handleRoundExpiry(params.roomId, token, deps).catch((error) => {
        console.error(
          `[matchTimer] error handling round expiry for round ${params.roundId} in room ${params.roomId}:`,
          error,
        );
      });
    }, delayMs);
    timer.unref?.();

    this.activeTimers.set(params.roomId, {
      roomId: params.roomId,
      matchId: params.matchId,
      roundId: params.roundId,
      roundNumber: params.roundNumber,
      token,
      generation,
      startedAtMs,
      endsAtMs,
      timer,
    });

    return {
      scheduled: true,
      token,
      generation,
      endsAtMs,
    };
  }

  clearRoundTimer(roomId: string, roundId?: string): boolean {
    const existing = this.activeTimers.get(roomId);
    if (!existing) {
      return false;
    }
    if (roundId !== undefined && existing.roundId !== roundId) {
      return false;
    }
    clearTimeout(existing.timer);
    this.activeTimers.delete(roomId);
    this.generationByRoom.set(
      roomId,
      (this.generationByRoom.get(roomId) ?? 0) + 1,
    );
    return true;
  }

  clearRoom(roomId: string): boolean {
    const cleared = this.clearRoundTimer(roomId);
    const roomRounds = this.roundIdsByRoom.get(roomId);
    if (roomRounds) {
      for (const rid of roomRounds) {
        this.expiredRoundIds.delete(rid);
      }
      this.roundIdsByRoom.delete(roomId);
    }
    return cleared;
  }

  shutdown(): void {
    this.isShuttingDown = true;
    for (const [roomId, entry] of this.activeTimers.entries()) {
      clearTimeout(entry.timer);
      this.activeTimers.delete(roomId);
      this.generationByRoom.set(
        roomId,
        (this.generationByRoom.get(roomId) ?? 0) + 1,
      );
    }
    this.expiredRoundIds.clear();
    this.roundIdsByRoom.clear();
  }

  async handleRoundExpiry(
    roomId: string,
    token: string,
    deps: MatchTimerDeps = {},
  ): Promise<RoundExpiredContext | null> {
    const prisma = deps.prisma ?? getPrismaClient();
    const now = deps.now ? deps.now() : new Date();

    return this.runWithRoomLock(roomId, async () => {
      if (this.isShuttingDown) {
        return null;
      }

      const active = this.activeTimers.get(roomId);
      if (!active || active.token !== token) {
        return null;
      }

      if (this.expiredRoundIds.has(active.roundId)) {
        clearTimeout(active.timer);
        this.activeTimers.delete(roomId);
        return null;
      }

      clearTimeout(active.timer);
      this.activeTimers.delete(roomId);

      const validated = await prisma.$transaction(async (tx) => {
        await lockRoomForUpdate(tx, roomId);

        const txRoom = await tx.room.findUnique({
          where: { id: roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        if (
          !txRoom ||
          txRoom.closedAt !== null ||
          !IN_ROUND_STATUS_SET.has(txRoom.status)
        ) {
          return null;
        }

        const match = await tx.match.findFirst({
          where: { id: active.matchId, roomId },
        });
        if (!match || !IN_ROUND_STATUS_SET.has(match.status)) {
          return null;
        }

        const round = await tx.round.findFirst({
          where: { id: active.roundId, matchId: active.matchId },
        });
        if (!round || round.status !== 'ACTIVE' || round.endedAt !== null) {
          return null;
        }

        return {
          roundId: round.id,
          roundNumber: round.roundNumber,
          isSuddenDeath: round.isSuddenDeath,
          startedAt: round.startedAt ?? new Date(active.startedAtMs),
          endsAt: round.endsAt ?? new Date(active.endsAtMs),
        };
      });

      if (!validated) {
        return null;
      }

      this.expiredRoundIds.add(validated.roundId);

      const roundEnded = roundEndedPayloadSchema.parse({
        roomId,
        matchId: active.matchId,
        roundId: validated.roundId,
        roundNumber: validated.roundNumber,
        reason: 'timer_expired',
        endedAt: validated.endsAt.toISOString(),
      });

      if (deps.io) {
        deps.io
          .to(roomChannel(roomId))
          .emit(SOCKET_EVENTS.ROUND_ENDED, roundEnded);
      }

      const context: RoundExpiredContext = {
        roomId,
        matchId: active.matchId,
        roundId: validated.roundId,
        roundNumber: validated.roundNumber,
        isSuddenDeath: validated.isSuddenDeath,
        startedAt: validated.startedAt,
        endsAt: validated.endsAt,
        expiredAt: now,
        roundEnded,
      };

      await deps.onRoundExpired?.(context);
      return context;
    });
  }
}

export const defaultMatchTimerService = new MatchTimerService();
