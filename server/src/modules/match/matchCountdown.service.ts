import { randomUUID } from 'node:crypto';
import {
  gameCountdownPayloadSchema,
  roomIdParamsSchema,
  SOCKET_EVENTS,
  type GameCountdownPayload,
  type GuestIdentity,
  type RoomState,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  emitRoomUpdated,
  lockRoomForUpdate,
  mapRoomToState,
} from '../rooms/room.helpers.js';
import {
  defaultRoomLifecycleManager,
  type RoomLifecycleManager,
} from '../rooms/roomLifecycle.manager.js';
import {
  cancelCountdown as cancelMatchStateCountdown,
  createInitialMatchState,
  startCountdown as startMatchStateCountdown,
  type MatchMachineState,
} from './matchStateMachine.js';

export const COUNTDOWN_SECONDS = 5;
export const COUNTDOWN_DURATION_MS = COUNTDOWN_SECONDS * 1000;

export type MatchCountdownPrismaClient = Pick<
  PrismaClient,
  'room' | 'roomMembership' | 'match' | '$transaction'
>;

export interface CountdownCompletedContext {
  readonly roomId: string;
  readonly matchId: string;
  readonly playerOneGuestId: string;
  readonly playerTwoGuestId: string;
  readonly roomState: RoomState;
}

export interface MatchCountdownDeps {
  prisma?: MatchCountdownPrismaClient;
  lifecycleManager?: RoomLifecycleManager;
  assertActiveSocket?: () => void;
  io?: TypedSocketServer;
  now?: () => Date;
  onCountdownCompleted?: (
    context: CountdownCompletedContext,
  ) => void | Promise<void>;
}

interface ActiveCountdownEntry {
  readonly roomId: string;
  readonly matchId: string;
  readonly token: string;
  readonly generation: number;
  readonly endsAtMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface StartCountdownResult {
  readonly room: RoomState;
  readonly countdown: GameCountdownPayload;
}

/**
 * Server-authoritative 5-second pre-match countdown coordinator.
 * Serializes start, cancellation, departure, and completion per room.
 */
export class MatchCountdownService {
  private readonly activeCountdowns = new Map<string, ActiveCountdownEntry>();
  private readonly generationByRoom = new Map<string, number>();
  private readonly roomLocks = new Map<string, Promise<void>>();
  private isShuttingDown = false;

  /**
   * Executes an async operation under a per-room FIFO lock so readiness
   * cancellations, departures, starts, and timer completions cannot race.
   */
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

  hasActiveCountdown(roomId: string): boolean {
    return this.activeCountdowns.has(roomId);
  }

  getActiveCountdown(
    roomId: string,
  ): { matchId: string; generation: number; endsAtMs: number } | null {
    const entry = this.activeCountdowns.get(roomId);
    if (!entry) {
      return null;
    }
    return {
      matchId: entry.matchId,
      generation: entry.generation,
      endsAtMs: entry.endsAtMs,
    };
  }

  clearRoom(roomId: string): boolean {
    const existing = this.activeCountdowns.get(roomId);
    if (!existing) {
      return false;
    }
    clearTimeout(existing.timer);
    this.activeCountdowns.delete(roomId);
    this.generationByRoom.set(
      roomId,
      (this.generationByRoom.get(roomId) ?? 0) + 1,
    );
    return true;
  }

  shutdown(): void {
    this.isShuttingDown = true;
    for (const [roomId, entry] of this.activeCountdowns.entries()) {
      clearTimeout(entry.timer);
      this.activeCountdowns.delete(roomId);
      this.generationByRoom.set(
        roomId,
        (this.generationByRoom.get(roomId) ?? 0) + 1,
      );
    }
  }

  async startInitialCountdown(
    guest: GuestIdentity,
    rawRoomId: string,
    deps: MatchCountdownDeps = {},
  ): Promise<StartCountdownResult> {
    const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;

    return this.runWithRoomLock(roomId, async () => {
      if (this.isShuttingDown) {
        throw new AppError(409, 'CONFLICT', 'Server is shutting down.');
      }
      if (this.activeCountdowns.has(roomId)) {
        throw new AppError(
          409,
          'CONFLICT',
          'Match countdown is already in progress.',
        );
      }

      const txNow = deps.now ? deps.now() : new Date();
      const { roomState, matchId } = await prisma.$transaction(async (tx) => {
        deps.assertActiveSocket?.();
        await lockRoomForUpdate(tx, roomId);

        const txRoom = await tx.room.findUnique({
          where: { id: roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        if (!txRoom || txRoom.closedAt !== null) {
          throw new AppError(404, 'NOT_FOUND', 'Room not found.');
        }

        if (txRoom.memberships.length !== 2) {
          throw new AppError(
            409,
            'CONFLICT',
            'Exactly two active players are required to start the match.',
          );
        }

        const [playerOne, playerTwo] = txRoom.memberships;
        const candidateMatchId = randomUUID();
        const initialState = createInitialMatchState({
          matchId: candidateMatchId,
          roomId,
          totalRegularRounds: txRoom.rounds === 5 ? 5 : 3,
          playerOneGuestId: playerOne!.guestId,
          playerTwoGuestId: playerTwo!.guestId,
          playerOneReady: playerOne!.isReady,
          playerTwoReady: playerTwo!.isReady,
        });

        const nextState = startMatchStateCountdown(initialState, {
          requesterGuestId: guest.guestId,
          hostGuestId: txRoom.hostId,
        });

        deps.assertActiveSocket?.();

        const createdMatch = await tx.match.create({
          data: {
            id: nextState.matchId,
            roomId,
            status: nextState.status,
            currentRoundNumber: nextState.currentRoundNumber,
            playerOneGuestId: nextState.playerOneGuestId,
            playerTwoGuestId: nextState.playerTwoGuestId,
            startedAt: txNow,
          },
        });

        const updatedRoom = await tx.room.update({
          where: { id: roomId },
          data: {
            status: nextState.status,
            joinOpen: false,
            lastActivityAt: txNow,
          },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        deps.assertActiveSocket?.();

        return {
          matchId: createdMatch.id,
          roomState: mapRoomToState(updatedRoom, (id) =>
            lifecycleManager.getConnectionStatus(id),
          ),
        };
      });

      return this.scheduleCommittedCountdown(roomId, matchId, roomState, deps);
    });
  }

  /**
   * Starts a fresh match countdown after both players accept a rematch from
   * MATCH_COMPLETED. Must be invoked while holding or inside room lock.
   */
  async startRematchCountdown(
    params: { readonly roomId: string },
    deps: MatchCountdownDeps = {},
  ): Promise<StartCountdownResult> {
    const { roomId } = roomIdParamsSchema.parse({ roomId: params.roomId });
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;

    if (this.isShuttingDown) {
      throw new AppError(409, 'CONFLICT', 'Server is shutting down.');
    }
    if (this.activeCountdowns.has(roomId)) {
      throw new AppError(
        409,
        'CONFLICT',
        'Match countdown is already in progress.',
      );
    }

    const txNow = deps.now ? deps.now() : new Date();
    const { roomState, matchId } = await prisma.$transaction(async (tx) => {
      await lockRoomForUpdate(tx, roomId);

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      if (!txRoom || txRoom.closedAt !== null) {
        throw new AppError(404, 'NOT_FOUND', 'Room not found.');
      }
      if (txRoom.status !== 'MATCH_COMPLETED') {
        throw new AppError(
          409,
          'CONFLICT',
          `Cannot start rematch from room state ${txRoom.status}.`,
        );
      }
      if (txRoom.memberships.length !== 2) {
        throw new AppError(
          409,
          'CONFLICT',
          'Exactly two active players are required for a rematch.',
        );
      }

      const [playerOne, playerTwo] = txRoom.memberships;
      const candidateMatchId = randomUUID();

      await tx.roomMembership.updateMany({
        where: { roomId, leftAt: null },
        data: { isReady: true },
      });

      const createdMatch = await tx.match.create({
        data: {
          id: candidateMatchId,
          roomId,
          status: 'COUNTDOWN',
          currentRoundNumber: 0,
          playerOneGuestId: playerOne!.guestId,
          playerTwoGuestId: playerTwo!.guestId,
          startedAt: txNow,
        },
      });

      const updatedRoom = await tx.room.update({
        where: { id: roomId },
        data: {
          status: 'COUNTDOWN',
          joinOpen: false,
          lastActivityAt: txNow,
        },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      return {
        matchId: createdMatch.id,
        roomState: mapRoomToState(
          updatedRoom,
          (id) => lifecycleManager.getConnectionStatus(id),
          { currentRoundNumber: 0 },
        ),
      };
    });

    return this.scheduleCommittedCountdown(roomId, matchId, roomState, deps, {
      nextRoundNumber: 1,
      totalRegularRounds: roomState.settings.rounds,
      isSuddenDeath: false,
    });
  }

  /**
   * Starts a synchronized 5-second countdown for the next regular or Sudden
   * Death round after a round result display period.
   */
  async startRoundCountdown(
    params: { readonly roomId: string; readonly matchId: string },
    deps: MatchCountdownDeps = {},
  ): Promise<StartCountdownResult> {
    const { roomId } = roomIdParamsSchema.parse({ roomId: params.roomId });
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;

    return this.runWithRoomLock(roomId, async () => {
      if (this.isShuttingDown) {
        throw new AppError(
          409,
          'CONFLICT',
          'Server is shutting down; cannot start round countdown.',
        );
      }

      const existingEntry = this.activeCountdowns.get(roomId);
      if (existingEntry) {
        clearTimeout(existingEntry.timer);
        this.activeCountdowns.delete(roomId);
      }

      const { matchId, currentRoundNumber, roomState } =
        await prisma.$transaction(async (tx) => {
          const txNow = deps.now ? deps.now() : new Date();
          await lockRoomForUpdate(tx, roomId);

          const txRoom = await tx.room.findUnique({
            where: { id: roomId },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });
          if (!txRoom || txRoom.closedAt !== null) {
            throw new AppError(404, 'NOT_FOUND', 'Room not found.');
          }
          if (
            txRoom.status !== 'ROUND_RESULT' &&
            txRoom.status !== 'SUDDEN_DEATH'
          ) {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot start next round countdown from room state ${txRoom.status}.`,
            );
          }
          if (txRoom.memberships.length !== 2) {
            throw new AppError(
              409,
              'CONFLICT',
              'Exactly two active players are required to continue the match.',
            );
          }

          const txMatch = await tx.match.findFirst({
            where: { id: params.matchId, roomId },
          });
          if (
            !txMatch ||
            (txMatch.status !== 'ROUND_RESULT' &&
              txMatch.status !== 'SUDDEN_DEATH')
          ) {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot start next round countdown from match state ${txMatch?.status ?? 'missing'}.`,
            );
          }

          await tx.match.update({
            where: { id: txMatch.id },
            data: { status: 'COUNTDOWN' },
          });

          const updatedRoom = await tx.room.update({
            where: { id: roomId },
            data: {
              status: 'COUNTDOWN',
              lastActivityAt: txNow,
            },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });

          return {
            matchId: txMatch.id,
            currentRoundNumber: txMatch.currentRoundNumber,
            roomState: mapRoomToState(
              updatedRoom,
              (id) => lifecycleManager.getConnectionStatus(id),
              { currentRoundNumber: txMatch.currentRoundNumber },
            ),
          };
        });

      const nextRoundNumber = currentRoundNumber + 1;
      const totalRegularRounds = roomState.settings.rounds;
      return this.scheduleCommittedCountdown(roomId, matchId, roomState, deps, {
        nextRoundNumber,
        totalRegularRounds,
        isSuddenDeath: nextRoundNumber > totalRegularRounds,
      });
    });
  }

  /**
   * Resumes an in-progress countdown after server restart using its original
   * persisted `endsAtMs` deadline without restarting a fresh 5-second timer.
   */
  resumeCountdown(
    params: {
      readonly roomId: string;
      readonly matchId: string;
      readonly endsAtMs: number;
    },
    deps: MatchCountdownDeps = {},
  ): boolean {
    if (this.isShuttingDown || this.activeCountdowns.has(params.roomId)) {
      return false;
    }

    const nowMs = (deps.now ? deps.now() : new Date()).getTime();
    const remainingMs = Math.max(0, params.endsAtMs - nowMs);
    const generation = (this.generationByRoom.get(params.roomId) ?? 0) + 1;
    this.generationByRoom.set(params.roomId, generation);
    const token = randomUUID();

    const timer = setTimeout(() => {
      void this.completeCountdown(params.roomId, token, deps);
    }, remainingMs);
    timer.unref?.();

    this.activeCountdowns.set(params.roomId, {
      roomId: params.roomId,
      matchId: params.matchId,
      token,
      generation,
      endsAtMs: params.endsAtMs,
      timer,
    });

    return true;
  }

  private scheduleCommittedCountdown(
    roomId: string,
    matchId: string,
    roomState: RoomState,
    deps: MatchCountdownDeps,
    roundMeta?: {
      readonly nextRoundNumber: number;
      readonly totalRegularRounds: number;
      readonly isSuddenDeath: boolean;
    },
  ): StartCountdownResult {
    const countdownStartedAt = deps.now ? deps.now() : new Date();
    const endsAtMs = countdownStartedAt.getTime() + COUNTDOWN_DURATION_MS;
    const endsAtIso = new Date(endsAtMs).toISOString();
    const generation = (this.generationByRoom.get(roomId) ?? 0) + 1;
    this.generationByRoom.set(roomId, generation);
    const token = randomUUID();

    const timer = setTimeout(() => {
      void this.completeCountdown(roomId, token, deps);
    }, COUNTDOWN_DURATION_MS);
    timer.unref?.();

    this.activeCountdowns.set(roomId, {
      roomId,
      matchId,
      token,
      generation,
      endsAtMs,
      timer,
    });

    const countdownPayload = gameCountdownPayloadSchema.parse({
      roomId,
      matchId,
      secondsRemaining: COUNTDOWN_SECONDS,
      endsAt: endsAtIso,
      cancelled: false,
      ...(roundMeta ?? {}),
    });

    if (deps.io) {
      emitRoomUpdated(deps.io, roomId, roomState);
      deps.io
        .to(roomChannel(roomId))
        .emit(SOCKET_EVENTS.GAME_COUNTDOWN, countdownPayload);
    }

    return {
      room: roomState,
      countdown: countdownPayload,
    };
  }

  /**
   * Cancels an active pre-match countdown when either player becomes Not Ready,
   * resetting both players to Not Ready and returning the room/match to LOBBY.
   */
  async cancelCountdownOnNotReady(
    roomId: string,
    deps: MatchCountdownDeps = {},
  ): Promise<{ room: RoomState; countdown: GameCountdownPayload | null }> {
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const now = deps.now ? deps.now() : new Date();

    return this.runWithRoomLock(roomId, async () => {
      const cancelledEntry = this.activeCountdowns.get(roomId) ?? null;
      this.clearRoom(roomId);

      const { roomState, cancelledMatchId } = await prisma.$transaction(
        async (tx) => {
          deps.assertActiveSocket?.();
          await lockRoomForUpdate(tx, roomId);

          const txRoom = await tx.room.findUnique({
            where: { id: roomId },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });
          if (!txRoom || txRoom.closedAt !== null) {
            throw new AppError(404, 'NOT_FOUND', 'Room not found.');
          }
          if (txRoom.status !== 'COUNTDOWN') {
            return {
              roomState: mapRoomToState(txRoom, (id) =>
                lifecycleManager.getConnectionStatus(id),
              ),
              cancelledMatchId: null,
            };
          }

          const activeMatch = await tx.match.findFirst({
            where: { roomId, status: 'COUNTDOWN' },
            orderBy: { createdAt: 'desc' },
          });

          if (activeMatch) {
            const machineState: MatchMachineState = {
              matchId: activeMatch.id,
              roomId,
              status: 'COUNTDOWN',
              totalRegularRounds: txRoom.rounds === 5 ? 5 : 3,
              currentRoundNumber: activeMatch.currentRoundNumber,
              playerOneGuestId: activeMatch.playerOneGuestId,
              playerTwoGuestId: activeMatch.playerTwoGuestId,
              playerOneReady: true,
              playerTwoReady: true,
              playerOneScore: activeMatch.playerOneScore,
              playerTwoScore: activeMatch.playerTwoScore,
              winnerGuestId: null,
              forfeitedByGuestId: null,
              interruptedReason: null,
              activeRound: null,
            };
            const nextState = cancelMatchStateCountdown(machineState);
            await tx.match.update({
              where: { id: activeMatch.id },
              data: {
                status: 'INTERRUPTED',
              },
            });
            void nextState;
          }

          await tx.roomMembership.updateMany({
            where: { roomId, leftAt: null },
            data: { isReady: false },
          });

          const updatedRoom = await tx.room.update({
            where: { id: roomId },
            data: {
              status: 'LOBBY',
              lastActivityAt: now,
            },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });

          deps.assertActiveSocket?.();

          return {
            roomState: mapRoomToState(updatedRoom, (id) =>
              lifecycleManager.getConnectionStatus(id),
            ),
            cancelledMatchId:
              activeMatch?.id ?? cancelledEntry?.matchId ?? null,
          };
        },
      );

      let countdownPayload: GameCountdownPayload | null = null;
      if (cancelledMatchId) {
        countdownPayload = gameCountdownPayloadSchema.parse({
          roomId,
          matchId: cancelledMatchId,
          secondsRemaining: 0,
          endsAt: now.toISOString(),
          cancelled: true,
        });
      }

      if (deps.io) {
        emitRoomUpdated(deps.io, roomId, roomState);
        if (countdownPayload) {
          deps.io
            .to(roomChannel(roomId))
            .emit(SOCKET_EVENTS.GAME_COUNTDOWN, countdownPayload);
        }
      }

      return { room: roomState, countdown: countdownPayload };
    });
  }

  /**
   * Cancels an active countdown timer and emits cancellation if a player leaves
   * during COUNTDOWN.
   */
  emitCancelledCountdown(
    roomId: string,
    matchId: string | null,
    deps: Pick<MatchCountdownDeps, 'io' | 'now'> = {},
  ): void {
    const existing = this.activeCountdowns.get(roomId);
    const targetMatchId = matchId ?? existing?.matchId ?? null;
    this.clearRoom(roomId);

    if (deps.io && targetMatchId) {
      const now = deps.now ? deps.now() : new Date();
      const payload = gameCountdownPayloadSchema.parse({
        roomId,
        matchId: targetMatchId,
        secondsRemaining: 0,
        endsAt: now.toISOString(),
        cancelled: true,
      });
      deps.io
        .to(roomChannel(roomId))
        .emit(SOCKET_EVENTS.GAME_COUNTDOWN, payload);
    }
  }

  /**
   * Completes the 5-second countdown only if the same countdown token is active,
   * both players remain present and Ready, and the match/room are still in COUNTDOWN.
   */
  async completeCountdown(
    roomId: string,
    token: string,
    deps: MatchCountdownDeps = {},
  ): Promise<CountdownCompletedContext | null> {
    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;

    return this.runWithRoomLock(roomId, async () => {
      if (this.isShuttingDown) {
        return null;
      }

      const active = this.activeCountdowns.get(roomId);
      if (!active || active.token !== token) {
        return null;
      }

      clearTimeout(active.timer);
      this.activeCountdowns.delete(roomId);

      const completed = await prisma.$transaction(async (tx) => {
        await lockRoomForUpdate(tx, roomId);

        const txRoom = await tx.room.findUnique({
          where: { id: roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        if (
          !txRoom ||
          txRoom.closedAt !== null ||
          txRoom.status !== 'COUNTDOWN' ||
          txRoom.memberships.length !== 2
        ) {
          return null;
        }

        const [playerOne, playerTwo] = txRoom.memberships;
        if (!playerOne!.isReady || !playerTwo!.isReady) {
          return null;
        }

        const match = await tx.match.findFirst({
          where: { id: active.matchId, roomId },
        });
        if (!match || match.status !== 'COUNTDOWN') {
          return null;
        }

        return {
          roomId,
          matchId: match.id,
          playerOneGuestId: playerOne!.guestId,
          playerTwoGuestId: playerTwo!.guestId,
          roomState: mapRoomToState(txRoom, (id) =>
            lifecycleManager.getConnectionStatus(id),
          ),
        };
      });

      if (!completed) {
        return null;
      }

      if (deps.io) {
        const finalCountdown = gameCountdownPayloadSchema.parse({
          roomId,
          matchId: completed.matchId,
          secondsRemaining: 0,
          endsAt: new Date(active.endsAtMs).toISOString(),
          cancelled: false,
        });
        deps.io
          .to(roomChannel(roomId))
          .emit(SOCKET_EVENTS.GAME_COUNTDOWN, finalCountdown);
      }

      await deps.onCountdownCompleted?.(completed);
      return completed;
    });
  }
}

export const defaultMatchCountdownService = new MatchCountdownService();
