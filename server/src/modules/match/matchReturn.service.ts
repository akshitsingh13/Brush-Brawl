import {
  RESULTS_RETURN_TIMEOUT_MS,
  resultsReturnRequestPayloadSchema,
  resultsReturnUpdatedPayloadSchema,
  roomIdParamsSchema,
  SOCKET_EVENTS,
  type GuestIdentity,
  type ResultsReturnUpdatedPayload,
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
  defaultMatchCountdownService,
  type MatchCountdownService,
} from './matchCountdown.service.js';
import {
  defaultMatchRematchService,
  type MatchRematchService,
} from './matchRematch.service.js';

export type MatchReturnPrismaClient = Pick<
  PrismaClient,
  '$transaction' | '$queryRaw' | 'room' | 'roomMembership' | 'match'
>;

export interface MatchReturnDeps {
  prisma?: MatchReturnPrismaClient;
  io?: TypedSocketServer;
  lifecycleManager?: RoomLifecycleManager;
  matchCountdownService?: MatchCountdownService;
  matchRematchService?: MatchRematchService;
  assertActiveSocket?: () => void;
  now?: () => Date;
}

interface ActiveReturnTimer {
  readonly expiresAtMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Manages the 5-minute post-results Return-to-Lobby window backed by durable
 * Match columns (`returnRequestedByGuestIds`, `returnDeadlineAt`) in PostgreSQL.
 */
export class MatchReturnService {
  private readonly timers = new Map<string, ActiveReturnTimer>();
  private isShuttingDown = false;

  clearRoom(roomId: string): void {
    const entry = this.timers.get(roomId);
    if (entry) {
      clearTimeout(entry.timer);
      this.timers.delete(roomId);
    }
  }

  shutdown(): void {
    this.isShuttingDown = true;
    for (const entry of this.timers.values()) {
      clearTimeout(entry.timer);
    }
    this.timers.clear();
  }

  ensureExpiryTimer(
    roomId: string,
    expiresAtMs: number,
    deps: MatchReturnDeps = {},
  ): void {
    if (this.isShuttingDown) {
      return;
    }
    const existing = this.timers.get(roomId);
    if (existing && existing.expiresAtMs === expiresAtMs) {
      return;
    }
    this.clearRoom(roomId);
    const nowMs = (deps.now ? deps.now() : new Date()).getTime();
    const delayMs = Math.max(0, expiresAtMs - nowMs);
    const timer = setTimeout(() => {
      void this.expireIfDue(roomId, deps);
    }, delayMs);
    timer.unref?.();
    this.timers.set(roomId, { expiresAtMs, timer });
  }

  async requestReturnToLobby(
    guest: GuestIdentity,
    rawPayload: unknown,
    deps: MatchReturnDeps = {},
  ): Promise<ResultsReturnUpdatedPayload> {
    const { roomId } = resultsReturnRequestPayloadSchema.parse(rawPayload);
    const countdownService =
      deps.matchCountdownService ?? defaultMatchCountdownService;

    return countdownService.runWithRoomLock(roomId, () =>
      this.executeLockedReturn(guest, roomId, deps),
    );
  }

  private async executeLockedReturn(
    guest: GuestIdentity,
    roomId: string,
    deps: MatchReturnDeps,
  ): Promise<ResultsReturnUpdatedPayload> {
    if (this.isShuttingDown) {
      throw new AppError(409, 'CONFLICT', 'Server is shutting down.');
    }

    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const rematchService =
      deps.matchRematchService ?? defaultMatchRematchService;
    const now = deps.now ? deps.now() : new Date();
    const nowMs = now.getTime();

    type TxOutcome =
      | {
          kind: 'expired';
          payload: ResultsReturnUpdatedPayload;
          lobbyRoom: RoomState;
        }
      | {
          kind: 'pending';
          payload: ResultsReturnUpdatedPayload;
          expiresAtMs: number;
          emit: boolean;
        }
      | {
          kind: 'completed';
          payload: ResultsReturnUpdatedPayload;
          lobbyRoom: RoomState;
        };

    const outcome: TxOutcome = await prisma.$transaction(async (tx) => {
      deps.assertActiveSocket?.();
      await lockRoomForUpdate(tx, roomId);

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });
      if (!txRoom || txRoom.closedAt !== null) {
        throw new AppError(404, 'NOT_FOUND', 'Room not found.');
      }

      const isMember = txRoom.memberships.some(
        (m) => m.guestId === guest.guestId,
      );
      if (!isMember) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You are not an active member of this room.',
        );
      }

      if (
        txRoom.status !== 'MATCH_COMPLETED' &&
        txRoom.status !== 'INTERRUPTED'
      ) {
        throw new AppError(
          409,
          'CONFLICT',
          `Return to lobby is only available after match completion (current status: ${txRoom.status}).`,
        );
      }

      const latestMatch = await tx.match.findFirst({
        where: { roomId },
        orderBy: { createdAt: 'desc' },
      });
      if (
        !latestMatch ||
        (latestMatch.status !== 'MATCH_COMPLETED' &&
          latestMatch.status !== 'INTERRUPTED')
      ) {
        throw new AppError(
          409,
          'CONFLICT',
          'Completed match record is required to return to lobby.',
        );
      }

      const existingReturned = latestMatch.returnRequestedByGuestIds ?? [];
      const existingDeadline = latestMatch.returnDeadlineAt;

      if (existingDeadline && nowMs >= existingDeadline.getTime()) {
        const lobbyRoom = await this.clearReturnAndTransitionToLobby(
          tx as unknown as MatchReturnPrismaClient,
          txRoom.id,
          latestMatch.id,
          txRoom.memberships.length,
          lifecycleManager,
          now,
        );
        return {
          kind: 'expired',
          payload: resultsReturnUpdatedPayloadSchema.parse({
            roomId,
            status: 'expired',
            returnedGuestIds: existingReturned,
            expiresAt: null,
          }),
          lobbyRoom,
        };
      }

      if (existingReturned.includes(guest.guestId) && existingDeadline) {
        return {
          kind: 'pending',
          payload: resultsReturnUpdatedPayloadSchema.parse({
            roomId,
            status: 'pending',
            returnedGuestIds: existingReturned,
            expiresAt: existingDeadline.toISOString(),
          }),
          expiresAtMs: existingDeadline.getTime(),
          emit: false,
        };
      }

      const nextReturned = existingReturned.includes(guest.guestId)
        ? existingReturned
        : [...existingReturned, guest.guestId];
      const activeMemberIds = txRoom.memberships.map((m) => m.guestId);
      const allReturned = activeMemberIds.every((id) =>
        nextReturned.includes(id),
      );

      if (allReturned) {
        const lobbyRoom = await this.clearReturnAndTransitionToLobby(
          tx as unknown as MatchReturnPrismaClient,
          txRoom.id,
          latestMatch.id,
          txRoom.memberships.length,
          lifecycleManager,
          now,
        );
        return {
          kind: 'completed',
          payload: resultsReturnUpdatedPayloadSchema.parse({
            roomId,
            status: 'completed',
            returnedGuestIds: nextReturned,
            expiresAt: null,
          }),
          lobbyRoom,
        };
      }

      const deadline =
        existingDeadline ?? new Date(nowMs + RESULTS_RETURN_TIMEOUT_MS);
      await tx.match.update({
        where: { id: latestMatch.id },
        data: {
          returnRequestedByGuestIds: nextReturned,
          returnDeadlineAt: deadline,
          rematchRequestedByGuestId: null,
          rematchAcceptedGuestIds: [],
          rematchExpiresAt: null,
        },
      });

      return {
        kind: 'pending',
        payload: resultsReturnUpdatedPayloadSchema.parse({
          roomId,
          status: 'pending',
          returnedGuestIds: nextReturned,
          expiresAt: deadline.toISOString(),
        }),
        expiresAtMs: deadline.getTime(),
        emit: true,
      };
    });

    rematchService.clearRoom(roomId);

    if (outcome.kind === 'pending') {
      this.ensureExpiryTimer(roomId, outcome.expiresAtMs, deps);
      if (outcome.emit && deps.io) {
        deps.io
          .to(roomChannel(roomId))
          .emit(SOCKET_EVENTS.RESULTS_RETURN_UPDATED, outcome.payload);
      }
      return outcome.payload;
    }

    this.clearRoom(roomId);
    if (deps.io) {
      deps.io
        .to(roomChannel(roomId))
        .emit(SOCKET_EVENTS.RESULTS_RETURN_UPDATED, outcome.payload);
      emitRoomUpdated(deps.io, roomId, outcome.lobbyRoom);
    }

    if (outcome.kind === 'expired') {
      throw new AppError(
        409,
        'CONFLICT',
        'Return-to-lobby window already expired; both players returned to lobby.',
      );
    }

    return outcome.payload;
  }

  /**
   * Deterministically expires a due 5-minute return-to-lobby window under room
   * lock. Safe against concurrent return requests or restarts.
   */
  async expireIfDue(
    rawRoomId: string,
    deps: MatchReturnDeps = {},
  ): Promise<{ expired: boolean; lobbyRoom: RoomState | null }> {
    const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
    const countdownService =
      deps.matchCountdownService ?? defaultMatchCountdownService;

    try {
      return await countdownService.runWithRoomLock(roomId, async () => {
        if (this.isShuttingDown) {
          return { expired: false, lobbyRoom: null };
        }

        const prisma = deps.prisma ?? getPrismaClient();
        const lifecycleManager =
          deps.lifecycleManager ?? defaultRoomLifecycleManager;
        const now = deps.now ? deps.now() : new Date();
        const nowMs = now.getTime();

        const txResult = await prisma.$transaction(async (tx) => {
          await lockRoomForUpdate(tx, roomId);
          const txRoom = await tx.room.findUnique({
            where: { id: roomId },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });
          if (
            !txRoom ||
            txRoom.closedAt !== null ||
            (txRoom.status !== 'MATCH_COMPLETED' &&
              txRoom.status !== 'INTERRUPTED')
          ) {
            return { kind: 'noop' as const };
          }

          const latestMatch = await tx.match.findFirst({
            where: { roomId },
            orderBy: { createdAt: 'desc' },
          });
          if (
            !latestMatch ||
            (latestMatch.status !== 'MATCH_COMPLETED' &&
              latestMatch.status !== 'INTERRUPTED') ||
            !latestMatch.returnDeadlineAt
          ) {
            return { kind: 'noop' as const };
          }

          if (nowMs < latestMatch.returnDeadlineAt.getTime()) {
            return {
              kind: 'still_pending' as const,
              expiresAtMs: latestMatch.returnDeadlineAt.getTime(),
            };
          }

          const lobbyRoom = await this.clearReturnAndTransitionToLobby(
            tx as unknown as MatchReturnPrismaClient,
            roomId,
            latestMatch.id,
            txRoom.memberships.length,
            lifecycleManager,
            now,
          );

          return {
            kind: 'expired' as const,
            lobbyRoom,
            payload: resultsReturnUpdatedPayloadSchema.parse({
              roomId,
              status: 'expired',
              returnedGuestIds: latestMatch.returnRequestedByGuestIds ?? [],
              expiresAt: null,
            }),
          };
        });

        if (txResult.kind === 'still_pending') {
          this.ensureExpiryTimer(roomId, txResult.expiresAtMs, deps);
          return { expired: false, lobbyRoom: null };
        }

        if (txResult.kind === 'noop') {
          this.clearRoom(roomId);
          return { expired: false, lobbyRoom: null };
        }

        this.clearRoom(roomId);
        if (deps.io) {
          deps.io
            .to(roomChannel(roomId))
            .emit(SOCKET_EVENTS.RESULTS_RETURN_UPDATED, txResult.payload);
          emitRoomUpdated(deps.io, roomId, txResult.lobbyRoom);
        }
        return { expired: true, lobbyRoom: txResult.lobbyRoom };
      });
    } catch (error) {
      console.error(
        `[return-lobby] failed to process return-to-lobby expiry for room ${roomId}:`,
        error,
      );
      return { expired: false, lobbyRoom: null };
    }
  }

  private async clearReturnAndTransitionToLobby(
    tx: MatchReturnPrismaClient,
    roomId: string,
    matchId: string,
    activeMemberCount: number,
    lifecycleManager: RoomLifecycleManager,
    now: Date,
  ): Promise<RoomState> {
    await tx.match.update({
      where: { id: matchId },
      data: {
        returnRequestedByGuestIds: [],
        returnDeadlineAt: null,
        rematchRequestedByGuestId: null,
        rematchAcceptedGuestIds: [],
        rematchExpiresAt: null,
      },
    });

    await tx.roomMembership.updateMany({
      where: { roomId, leftAt: null },
      data: { isReady: false },
    });

    const updatedRoom = await tx.room.update({
      where: { id: roomId },
      data: {
        status: 'LOBBY',
        joinOpen: activeMemberCount < 2,
        lastActivityAt: now,
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    return mapRoomToState(updatedRoom, (id) =>
      lifecycleManager.getConnectionStatus(id),
    );
  }
}

export const defaultMatchReturnService = new MatchReturnService();
