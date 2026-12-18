import {
  rematchRequestPayloadSchema,
  rematchUpdatedPayloadSchema,
  roomIdParamsSchema,
  SOCKET_EVENTS,
  type GuestIdentity,
  type RematchAction,
  type RematchUpdatedPayload,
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
  type MatchCountdownDeps,
  type MatchCountdownService,
} from './matchCountdown.service.js';

export const REMATCH_TIMEOUT_MS = 30_000;

export type RematchPrismaClient = Pick<
  PrismaClient,
  '$transaction' | '$queryRaw' | 'room' | 'roomMembership' | 'match'
>;

export interface MatchRematchDeps extends MatchCountdownDeps {
  prisma?: RematchPrismaClient;
  io?: TypedSocketServer;
  lifecycleManager?: RoomLifecycleManager;
  matchCountdownService?: MatchCountdownService;
  assertActiveSocket?: () => void;
  now?: () => Date;
}

interface ActiveRematchTimer {
  readonly expiresAtMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Manages the server-authoritative mutual rematch lifecycle (30-second window)
 * backed by durable Match columns in PostgreSQL so pending requests,
 * acceptances, and deadlines survive server restarts.
 */
export class MatchRematchService {
  private readonly timers = new Map<string, ActiveRematchTimer>();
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
    deps: MatchRematchDeps = {},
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

  async handleRematchAction(
    guest: GuestIdentity,
    rawPayload: unknown,
    deps: MatchRematchDeps = {},
  ): Promise<RematchUpdatedPayload> {
    const { roomId, action } = rematchRequestPayloadSchema.parse(rawPayload);
    const countdownService =
      deps.matchCountdownService ?? defaultMatchCountdownService;

    return countdownService.runWithRoomLock(roomId, () =>
      this.executeLockedAction(guest, roomId, action, deps),
    );
  }

  private async executeLockedAction(
    guest: GuestIdentity,
    roomId: string,
    action: RematchAction,
    deps: MatchRematchDeps,
  ): Promise<RematchUpdatedPayload> {
    if (this.isShuttingDown) {
      throw new AppError(409, 'CONFLICT', 'Server is shutting down.');
    }

    const prisma = deps.prisma ?? getPrismaClient();
    const lifecycleManager =
      deps.lifecycleManager ?? defaultRoomLifecycleManager;
    const countdownService =
      deps.matchCountdownService ?? defaultMatchCountdownService;
    const now = deps.now ? deps.now() : new Date();
    const nowMs = now.getTime();

    type TxOutcome =
      | {
          kind: 'expired';
          payload: RematchUpdatedPayload;
          lobbyRoom: RoomState | null;
        }
      | {
          kind: 'pending';
          payload: RematchUpdatedPayload;
          expiresAtMs: number;
          emit: boolean;
        }
      | {
          kind: 'declined';
          payload: RematchUpdatedPayload;
          lobbyRoom: RoomState | null;
        }
      | {
          kind: 'accepted';
          payload: RematchUpdatedPayload;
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
      if (txRoom.status !== 'MATCH_COMPLETED') {
        throw new AppError(
          409,
          'CONFLICT',
          `Rematch is only available after match completion (current status: ${txRoom.status}).`,
        );
      }
      if (txRoom.memberships.length !== 2) {
        throw new AppError(
          409,
          'CONFLICT',
          'Both players must remain in the room for a rematch.',
        );
      }

      const latestMatch = await tx.match.findFirst({
        where: { roomId },
        orderBy: { createdAt: 'desc' },
      });
      if (!latestMatch || latestMatch.status !== 'MATCH_COMPLETED') {
        throw new AppError(
          409,
          'CONFLICT',
          'Completed match record is required for a rematch.',
        );
      }

      const hasPending =
        Boolean(latestMatch.rematchRequestedByGuestId) &&
        Boolean(latestMatch.rematchExpiresAt);
      const isExpired =
        hasPending && nowMs >= latestMatch.rematchExpiresAt!.getTime();

      if (isExpired) {
        const lobbyRoom = await this.clearRematchAndReturnToLobby(
          tx as unknown as RematchPrismaClient,
          txRoom.id,
          latestMatch.id,
          txRoom.memberships.length,
          lifecycleManager,
          now,
        );
        return {
          kind: 'expired',
          payload: rematchUpdatedPayloadSchema.parse({
            roomId,
            status: 'expired',
            requestedByGuestId: latestMatch.rematchRequestedByGuestId,
            acceptedGuestIds: latestMatch.rematchAcceptedGuestIds,
            expiresAt: null,
          }),
          lobbyRoom,
        };
      }

      if (action === 'request') {
        if (hasPending) {
          if (latestMatch.rematchRequestedByGuestId === guest.guestId) {
            return {
              kind: 'pending',
              payload: rematchUpdatedPayloadSchema.parse({
                roomId,
                status: 'pending',
                requestedByGuestId: latestMatch.rematchRequestedByGuestId,
                acceptedGuestIds: latestMatch.rematchAcceptedGuestIds,
                expiresAt: latestMatch.rematchExpiresAt!.toISOString(),
              }),
              expiresAtMs: latestMatch.rematchExpiresAt!.getTime(),
              emit: false,
            };
          }
          throw new AppError(
            409,
            'CONFLICT',
            'A rematch request is already pending.',
          );
        }

        const expiresAtMs = nowMs + REMATCH_TIMEOUT_MS;
        const expiresAt = new Date(expiresAtMs);
        await tx.match.update({
          where: { id: latestMatch.id },
          data: {
            rematchRequestedByGuestId: guest.guestId,
            rematchAcceptedGuestIds: [guest.guestId],
            rematchExpiresAt: expiresAt,
          },
        });

        return {
          kind: 'pending',
          payload: rematchUpdatedPayloadSchema.parse({
            roomId,
            status: 'pending',
            requestedByGuestId: guest.guestId,
            acceptedGuestIds: [guest.guestId],
            expiresAt: expiresAt.toISOString(),
          }),
          expiresAtMs,
          emit: true,
        };
      }

      if (!hasPending) {
        throw new AppError(
          409,
          'CONFLICT',
          'No active rematch request exists for this match.',
        );
      }

      if (action === 'decline') {
        const lobbyRoom = await this.clearRematchAndReturnToLobby(
          tx as unknown as RematchPrismaClient,
          txRoom.id,
          latestMatch.id,
          txRoom.memberships.length,
          lifecycleManager,
          now,
        );
        return {
          kind: 'declined',
          payload: rematchUpdatedPayloadSchema.parse({
            roomId,
            status: 'declined',
            requestedByGuestId: latestMatch.rematchRequestedByGuestId,
            acceptedGuestIds: latestMatch.rematchAcceptedGuestIds,
            expiresAt: null,
          }),
          lobbyRoom,
        };
      }

      // action === 'accept'
      if (latestMatch.rematchAcceptedGuestIds.includes(guest.guestId)) {
        return {
          kind: 'pending',
          payload: rematchUpdatedPayloadSchema.parse({
            roomId,
            status: 'pending',
            requestedByGuestId: latestMatch.rematchRequestedByGuestId,
            acceptedGuestIds: latestMatch.rematchAcceptedGuestIds,
            expiresAt: latestMatch.rematchExpiresAt!.toISOString(),
          }),
          expiresAtMs: latestMatch.rematchExpiresAt!.getTime(),
          emit: false,
        };
      }

      const nextAccepted = [
        ...latestMatch.rematchAcceptedGuestIds,
        guest.guestId,
      ];
      const participantIds = txRoom.memberships.map((m) => m.guestId);
      const allAccepted = participantIds.every((id) =>
        nextAccepted.includes(id),
      );

      if (!allAccepted) {
        await tx.match.update({
          where: { id: latestMatch.id },
          data: {
            rematchAcceptedGuestIds: nextAccepted,
          },
        });
        return {
          kind: 'pending',
          payload: rematchUpdatedPayloadSchema.parse({
            roomId,
            status: 'pending',
            requestedByGuestId: latestMatch.rematchRequestedByGuestId,
            acceptedGuestIds: nextAccepted,
            expiresAt: latestMatch.rematchExpiresAt!.toISOString(),
          }),
          expiresAtMs: latestMatch.rematchExpiresAt!.getTime(),
          emit: true,
        };
      }

      await tx.match.update({
        where: { id: latestMatch.id },
        data: {
          rematchRequestedByGuestId: null,
          rematchAcceptedGuestIds: [],
          rematchExpiresAt: null,
        },
      });

      return {
        kind: 'accepted',
        payload: rematchUpdatedPayloadSchema.parse({
          roomId,
          status: 'accepted',
          requestedByGuestId: latestMatch.rematchRequestedByGuestId,
          acceptedGuestIds: nextAccepted,
          expiresAt: null,
        }),
      };
    });

    if (outcome.kind === 'expired') {
      this.clearRoom(roomId);
      if (deps.io) {
        deps.io
          .to(roomChannel(roomId))
          .emit(SOCKET_EVENTS.REMATCH_UPDATED, outcome.payload);
        if (outcome.lobbyRoom) {
          emitRoomUpdated(deps.io, roomId, outcome.lobbyRoom);
        }
      }
      throw new AppError(
        409,
        'CONFLICT',
        'Rematch request has expired. Returning to lobby.',
      );
    }

    if (outcome.kind === 'pending') {
      this.ensureExpiryTimer(roomId, outcome.expiresAtMs, deps);
      if (outcome.emit && deps.io) {
        deps.io
          .to(roomChannel(roomId))
          .emit(SOCKET_EVENTS.REMATCH_UPDATED, outcome.payload);
      }
      return outcome.payload;
    }

    if (outcome.kind === 'declined') {
      this.clearRoom(roomId);
      if (deps.io) {
        deps.io
          .to(roomChannel(roomId))
          .emit(SOCKET_EVENTS.REMATCH_UPDATED, outcome.payload);
        if (outcome.lobbyRoom) {
          emitRoomUpdated(deps.io, roomId, outcome.lobbyRoom);
        }
      }
      return outcome.payload;
    }

    // outcome.kind === 'accepted'
    this.clearRoom(roomId);
    if (deps.io) {
      deps.io
        .to(roomChannel(roomId))
        .emit(SOCKET_EVENTS.REMATCH_UPDATED, outcome.payload);
    }

    await countdownService.startRematchCountdown(
      { roomId },
      {
        prisma: deps.prisma as MatchCountdownDeps['prisma'],
        io: deps.io,
        lifecycleManager,
        onCountdownCompleted: deps.onCountdownCompleted,
        now: deps.now,
      },
    );

    return outcome.payload;
  }

  /**
   * Deterministically expires a due rematch in PostgreSQL under room lock.
   * Safe against concurrent accept/decline/recovery/timeout races.
   */
  async expireIfDue(
    rawRoomId: string,
    deps: MatchRematchDeps = {},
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
            txRoom.status !== 'MATCH_COMPLETED'
          ) {
            return { kind: 'noop' as const };
          }

          const latestMatch = await tx.match.findFirst({
            where: { roomId },
            orderBy: { createdAt: 'desc' },
          });
          if (
            !latestMatch ||
            latestMatch.status !== 'MATCH_COMPLETED' ||
            !latestMatch.rematchRequestedByGuestId ||
            !latestMatch.rematchExpiresAt
          ) {
            return { kind: 'noop' as const };
          }

          if (nowMs < latestMatch.rematchExpiresAt.getTime()) {
            return {
              kind: 'still_pending' as const,
              expiresAtMs: latestMatch.rematchExpiresAt.getTime(),
            };
          }

          const lobbyRoom = await this.clearRematchAndReturnToLobby(
            tx as unknown as RematchPrismaClient,
            roomId,
            latestMatch.id,
            txRoom.memberships.length,
            lifecycleManager,
            now,
          );

          return {
            kind: 'expired' as const,
            lobbyRoom,
            payload: rematchUpdatedPayloadSchema.parse({
              roomId,
              status: 'expired',
              requestedByGuestId: latestMatch.rematchRequestedByGuestId,
              acceptedGuestIds: latestMatch.rematchAcceptedGuestIds,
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
            .emit(SOCKET_EVENTS.REMATCH_UPDATED, txResult.payload);
          if (txResult.lobbyRoom) {
            emitRoomUpdated(deps.io, roomId, txResult.lobbyRoom);
          }
        }
        return { expired: true, lobbyRoom: txResult.lobbyRoom };
      });
    } catch (error) {
      console.error(
        `[rematch] failed to process rematch expiry for room ${roomId}:`,
        error,
      );
      return { expired: false, lobbyRoom: null };
    }
  }

  private async clearRematchAndReturnToLobby(
    tx: RematchPrismaClient,
    roomId: string,
    matchId: string,
    activeMemberCount: number,
    lifecycleManager: RoomLifecycleManager,
    now: Date,
  ): Promise<RoomState> {
    await tx.match.update({
      where: { id: matchId },
      data: {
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

export const defaultMatchRematchService = new MatchRematchService();
