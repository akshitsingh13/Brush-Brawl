import { randomUUID } from 'node:crypto';
import {
  roomClosedPayloadSchema,
  roomHostTransferCancelledPayloadSchema,
  sessionReplacedPayloadSchema,
  SOCKET_EVENTS,
  type PlayerConnectionStatus,
  type RoomState,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  guestChannel,
  roomChannel,
  type TypedSocketServer,
} from '../../sockets/channels.js';
import {
  defaultHostTransferStore,
  type HostTransferStore,
} from './hostTransfer.store.js';
import {
  defaultJoinRequestStore,
  LOBBY_INACTIVITY_TTL_MS,
  type JoinRequestStore,
} from './joinRequests.store.js';
import {
  defaultDrawingStreamService,
  type DrawingStreamService,
} from '../drawing/drawingStream.service.js';
import {
  defaultLobbyChatStore,
  type LobbyChatStore,
} from './lobbyChat.store.js';
import {
  defaultSocialRateLimitStore,
  type SocialRateLimitStore,
} from './social.service.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  emitRoomUpdated,
  lockRoomForUpdate,
  mapRoomToState,
} from './room.helpers.js';
import { cleanupExpiredReports } from '../reports/reports.service.js';

export const DISCONNECT_GRACE_TTL_MS = 30_000;
export const INACTIVITY_SWEEP_INTERVAL_MS = 60_000;
export const CLOSED_ROOM_PURGE_GRACE_MS = 5 * 60 * 1000;

export type RoomLifecyclePrismaClient = Pick<
  PrismaClient,
  'room' | 'roomMembership' | '$transaction'
> &
  Partial<Pick<PrismaClient, 'report'>>;

export interface RoomLifecycleDeps {
  prisma?: RoomLifecyclePrismaClient;
  joinRequestStore?: JoinRequestStore;
  hostTransferStore?: HostTransferStore;
  lobbyChatStore?: LobbyChatStore;
  socialRateLimitStore?: SocialRateLimitStore;
  drawingStreamService?: DrawingStreamService;
  io?: TypedSocketServer;
  now?: () => Date;
  onRoomClosedCleanup?: (roomId: string) => void;
  onMatchGraceExpired?: (
    roomId: string,
    guestId: string,
  ) => void | Promise<void>;
}

const ACTIVE_MATCH_ROOM_STATUSES = new Set<string>([
  'COUNTDOWN',
  'ROUND_ACTIVE',
  'EVALUATING',
  'ROUND_RESULT',
  'SUDDEN_DEATH',
]);

interface GraceEntry {
  roomId: string;
  guestId: string;
  token: string;
  timer: ReturnType<typeof setTimeout>;
  expiresAtMs: number;
}

interface TempHostAssignment {
  originalHostId: string;
  tempHostId: string;
}

function pairKey(roomId: string, guestId: string): string {
  return `${roomId}:${guestId}`;
}

/**
 * Manages guest socket presence, 30-second pre-match disconnect grace periods,
 * temporary/permanent host transfers on disconnect, and 15-minute lobby inactivity cleanup.
 */
export class RoomLifecycleManager {
  private readonly activeSocketByGuest = new Map<string, string>();
  private readonly disconnectedGuests = new Set<string>();
  private readonly guestOperationQueues = new Map<string, Promise<void>>();
  private readonly graceEntries = new Map<string, GraceEntry>();
  private readonly tempHostByRoom = new Map<string, TempHostAssignment>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private cleanupInFlight = false;
  private isShuttingDown = false;

  getConnectionStatus(guestId: string): PlayerConnectionStatus {
    return this.disconnectedGuests.has(guestId) ? 'disconnected' : 'connected';
  }

  isGuestConnected(guestId: string): boolean {
    return this.activeSocketByGuest.has(guestId);
  }

  getActiveSocketId(guestId: string): string | null {
    return this.activeSocketByGuest.get(guestId) ?? null;
  }

  isActiveSocket(guestId: string, socketId: string): boolean {
    return this.activeSocketByGuest.get(guestId) === socketId;
  }

  assertActiveSocket(guestId: string, socketId: string): void {
    if (!this.isActiveSocket(guestId, socketId)) {
      throw new AppError(
        409,
        'CONFLICT',
        'This session is now active in another tab.',
      );
    }
  }

  getGraceCount(): number {
    return this.graceEntries.size;
  }

  getTempHostAssignment(roomId: string): TempHostAssignment | null {
    return this.tempHostByRoom.get(roomId) ?? null;
  }

  clearTempHost(roomId: string): void {
    this.tempHostByRoom.delete(roomId);
  }

  clearRoomState(roomId: string, guestId?: string): void {
    if (guestId !== undefined) {
      const key = pairKey(roomId, guestId);
      const entry = this.graceEntries.get(key);
      if (entry) {
        clearTimeout(entry.timer);
        this.graceEntries.delete(key);
      }
      const temp = this.tempHostByRoom.get(roomId);
      if (
        temp &&
        (temp.originalHostId === guestId || temp.tempHostId === guestId)
      ) {
        this.tempHostByRoom.delete(roomId);
      }
      return;
    }

    for (const [key, entry] of this.graceEntries.entries()) {
      if (entry.roomId === roomId) {
        clearTimeout(entry.timer);
        this.graceEntries.delete(key);
      }
    }
    this.tempHostByRoom.delete(roomId);
  }

  /**
   * Registers a newly authenticated socket for a guest, cancels any pending grace timers,
   * restores authorized room channels, and restores temporary host ownership if applicable.
   */
  /**
   * Serializes state-changing guest operations (socket ownership transfer,
   * PLAYER_READY, ROOM_LEAVE) per guestId in strict FIFO order.
   * Callers must never acquire multiple guest locks or re-enter the same
   * guest lock recursively.
   */
  async runWithGuestLock<T>(guestId: string, fn: () => Promise<T>): Promise<T> {
    const previous =
      this.guestOperationQueues.get(guestId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(
      () => gate,
      () => gate,
    );
    this.guestOperationQueues.set(guestId, tail);

    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.guestOperationQueues.get(guestId) === tail) {
        this.guestOperationQueues.delete(guestId);
      }
    }
  }

  async handleSocketConnected(
    guestId: string,
    socketId: string,
    joinRoomChannel: (channel: string) => Promise<void> | void,
    deps: RoomLifecycleDeps = {},
  ): Promise<void> {
    return this.runWithGuestLock(guestId, async () => {
      this.isShuttingDown = false;

      const previousSocketId = this.activeSocketByGuest.get(guestId);
      this.activeSocketByGuest.set(guestId, socketId);

      if (previousSocketId && previousSocketId !== socketId && deps.io) {
        deps.io
          .to(previousSocketId)
          .emit(
            SOCKET_EVENTS.SESSION_REPLACED,
            sessionReplacedPayloadSchema.parse({ reason: 'duplicate_tab' }),
          );
        const previousSocket = deps.io.sockets.sockets.get(previousSocketId);
        if (previousSocket) {
          previousSocket.disconnect(true);
        } else {
          deps.io.in(previousSocketId).disconnectSockets(true);
        }
      }

      const wasDisconnected = this.disconnectedGuests.delete(guestId);

      for (const [key, entry] of this.graceEntries.entries()) {
        if (entry.guestId === guestId) {
          clearTimeout(entry.timer);
          this.graceEntries.delete(key);
        }
      }

      const prisma = deps.prisma ?? this.tryGetPrisma();
      if (
        !prisma?.roomMembership ||
        typeof prisma.roomMembership.findMany !== 'function'
      ) {
        return;
      }

      const stillOwnsSocket = (): boolean =>
        this.activeSocketByGuest.get(guestId) === socketId &&
        !this.isShuttingDown;

      const memberships = await prisma.roomMembership.findMany({
        where: {
          guestId,
          leftAt: null,
          room: { closedAt: null },
        },
        select: {
          roomId: true,
          room: {
            select: { status: true },
          },
        },
      });

      if (!stillOwnsSocket()) {
        return;
      }

      for (const membership of memberships) {
        if (!stillOwnsSocket()) {
          return;
        }
        await joinRoomChannel(roomChannel(membership.roomId));
      }

      if (!wasDisconnected || !stillOwnsSocket()) {
        return;
      }

      for (const membership of memberships) {
        if (!stillOwnsSocket()) {
          return;
        }
        const status =
          membership.room?.status ??
          (
            await prisma.room.findUnique({
              where: { id: membership.roomId },
              select: { status: true },
            })
          )?.status;
        if (status === 'LOBBY') {
          const updatedState = await this.restoreHostOrFetchRoomState(
            membership.roomId,
            guestId,
            prisma,
          );
          if (!stillOwnsSocket()) {
            return;
          }
          if (updatedState && deps.io) {
            emitRoomUpdated(deps.io, membership.roomId, updatedState);
          }
          continue;
        }

        if (status && ACTIVE_MATCH_ROOM_STATUSES.has(status)) {
          const activeRoom = await prisma.room.findUnique({
            where: { id: membership.roomId },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });
          if (!stillOwnsSocket()) {
            return;
          }
          if (activeRoom && activeRoom.closedAt === null && deps.io) {
            const roomState = mapRoomToState(activeRoom, (id) =>
              this.getConnectionStatus(id),
            );
            emitRoomUpdated(deps.io, membership.roomId, roomState);
          }
        }
      }
    });
  }

  /**
   * Handles socket disconnection. Starts a 30-second grace period and temporary host transfer
   * only when the guest's last active socket disconnects.
   */
  async handleSocketDisconnected(
    guestId: string,
    socketId: string,
    deps: RoomLifecycleDeps = {},
  ): Promise<{ isLastSocket: boolean }> {
    if (this.activeSocketByGuest.get(guestId) !== socketId) {
      return { isLastSocket: false };
    }
    this.activeSocketByGuest.delete(guestId);

    this.disconnectedGuests.add(guestId);

    const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
    joinRequestStore.cancelRequestsByRequester(guestId);

    const prisma = deps.prisma ?? this.tryGetPrisma();
    if (
      this.isShuttingDown ||
      !prisma?.roomMembership ||
      typeof prisma.roomMembership.findMany !== 'function'
    ) {
      return { isLastSocket: true };
    }

    const memberships = await prisma.roomMembership.findMany({
      where: {
        guestId,
        leftAt: null,
        room: {
          closedAt: null,
        },
      },
      select: {
        roomId: true,
        room: {
          select: { status: true },
        },
      },
    });

    const nowMs = (deps.now ? deps.now() : new Date()).getTime();

    for (const membership of memberships) {
      if (this.isShuttingDown || this.isGuestConnected(guestId)) {
        break;
      }

      const status =
        membership.room?.status ??
        (
          await prisma.room.findUnique({
            where: { id: membership.roomId },
            select: { status: true },
          })
        )?.status;
      const isLobby = status === 'LOBBY';
      const isActiveMatch =
        status !== undefined && ACTIVE_MATCH_ROOM_STATUSES.has(status);
      if (!isLobby && !isActiveMatch) {
        continue;
      }

      const key = pairKey(membership.roomId, guestId);
      if (!this.graceEntries.has(key)) {
        const token = randomUUID();
        const timer = setTimeout(() => {
          void this.expireGracePeriod(
            membership.roomId,
            guestId,
            token,
            deps,
          ).catch((error) => {
            console.error(
              `[lifecycle] error expiring grace for guest ${guestId} in room ${membership.roomId}:`,
              error,
            );
          });
        }, DISCONNECT_GRACE_TTL_MS);
        timer.unref?.();

        this.graceEntries.set(key, {
          roomId: membership.roomId,
          guestId,
          token,
          timer,
          expiresAtMs: nowMs + DISCONNECT_GRACE_TTL_MS,
        });
      }

      const roomState = isLobby
        ? await this.applyDisconnectAndTempHost(
            membership.roomId,
            guestId,
            prisma,
          )
        : await (async () => {
            const activeRoom = await prisma.room.findUnique({
              where: { id: membership.roomId },
              include: ACTIVE_MEMBERSHIPS_INCLUDE,
            });
            if (!activeRoom || activeRoom.closedAt !== null) {
              return null;
            }
            return mapRoomToState(activeRoom, (id) =>
              this.getConnectionStatus(id),
            );
          })();
      if (roomState && deps.io) {
        emitRoomUpdated(deps.io, membership.roomId, roomState);
      }
    }

    return { isLastSocket: true };
  }

  /**
   * Expires a disconnected player's 30-second grace period if they have not reconnected,
   * releasing their membership, making any temporary host transfer permanent, or closing the room.
   */
  async expireGracePeriod(
    roomId: string,
    guestId: string,
    token: string,
    deps: RoomLifecycleDeps = {},
  ): Promise<void> {
    if (this.isShuttingDown) {
      return;
    }

    const key = pairKey(roomId, guestId);
    const entry = this.graceEntries.get(key);
    if (!entry || entry.token !== token) {
      return;
    }

    clearTimeout(entry.timer);
    this.graceEntries.delete(key);

    if (
      this.isGuestConnected(guestId) ||
      !this.disconnectedGuests.has(guestId)
    ) {
      return;
    }

    const prisma = deps.prisma ?? this.tryGetPrisma();
    if (!prisma) {
      return;
    }

    const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
    const hostTransferStore =
      deps.hostTransferStore ?? defaultHostTransferStore;
    const lobbyChatStore = deps.lobbyChatStore ?? defaultLobbyChatStore;
    const socialRateLimitStore =
      deps.socialRateLimitStore ?? defaultSocialRateLimitStore;
    const drawingStreamService =
      deps.drawingStreamService ?? defaultDrawingStreamService;
    const now = deps.now ? deps.now() : new Date();

    const txResult = await prisma.$transaction(async (tx) => {
      await lockRoomForUpdate(tx, roomId);

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      if (!txRoom || txRoom.closedAt !== null) {
        return null;
      }

      if (ACTIVE_MATCH_ROOM_STATUSES.has(txRoom.status)) {
        if (
          this.isGuestConnected(guestId) ||
          !this.disconnectedGuests.has(guestId)
        ) {
          return null;
        }
        return { kind: 'match_grace_expired' as const };
      }

      if (txRoom.status !== 'LOBBY') {
        return null;
      }

      if (
        this.isGuestConnected(guestId) ||
        !this.disconnectedGuests.has(guestId)
      ) {
        return null;
      }

      const targetMembership = txRoom.memberships.find(
        (m) => m.guestId === guestId,
      );
      if (!targetMembership) {
        return null;
      }

      await tx.roomMembership.update({
        where: {
          roomId_guestId: {
            roomId,
            guestId,
          },
        },
        data: {
          leftAt: now,
          isReady: false,
        },
      });

      const remainingMembers = txRoom.memberships.filter(
        (m) => m.guestId !== guestId,
      );

      this.tempHostByRoom.delete(roomId);

      if (remainingMembers.length === 0) {
        await tx.room.update({
          where: { id: roomId },
          data: {
            closedAt: now,
            lastActivityAt: now,
          },
        });
        return { closed: true as const, room: null };
      }

      const nextHostId =
        txRoom.hostId === guestId
          ? remainingMembers[0]!.guestId
          : txRoom.hostId;

      const updatedRoom = await tx.room.update({
        where: { id: roomId },
        data: {
          hostId: nextHostId,
          lastActivityAt: now,
        },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      return {
        closed: false as const,
        room: mapRoomToState(updatedRoom, (id) => this.getConnectionStatus(id)),
      };
    });

    if (!txResult) {
      return;
    }

    if ('kind' in txResult && txResult.kind === 'match_grace_expired') {
      await deps.onMatchGraceExpired?.(roomId, guestId);
      return;
    }

    const cancelledTransfer = hostTransferStore.cancelTransferByRoom(roomId);
    if (cancelledTransfer && deps.io) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }

    if (txResult.closed) {
      joinRequestStore.cancelRequestsByRoom(roomId);
      lobbyChatStore.clearRoom(roomId);
      socialRateLimitStore.clearRoom(roomId);
      drawingStreamService.clearRoom(roomId);
      if (deps.io) {
        deps.io
          .to(roomChannel(roomId))
          .emit(
            SOCKET_EVENTS.ROOM_CLOSED,
            roomClosedPayloadSchema.parse({ roomId, reason: 'empty' }),
          );
        await deps.io.in(roomChannel(roomId)).socketsLeave(roomChannel(roomId));
      }
      return;
    }

    if (deps.io) {
      await deps.io.in(guestChannel(guestId)).socketsLeave(roomChannel(roomId));
      emitRoomUpdated(deps.io, roomId, txResult.room);
    }
  }

  /**
   * Queries PostgreSQL for LOBBY rooms inactive for at least 15 minutes and closes them
   * transactionally under lock, revalidating Room.lastActivityAt inside the transaction.
   */
  async cleanupInactiveLobbies(
    deps: RoomLifecycleDeps = {},
  ): Promise<string[]> {
    if (this.cleanupInFlight || this.isShuttingDown) {
      return [];
    }

    const prisma = deps.prisma ?? this.tryGetPrisma();
    if (!prisma) {
      return [];
    }

    this.cleanupInFlight = true;
    const closedRoomIds: string[] = [];

    try {
      const now = deps.now ? deps.now() : new Date();
      const cutoff = new Date(now.getTime() - LOBBY_INACTIVITY_TTL_MS);

      const candidates = await prisma.room.findMany({
        where: {
          closedAt: null,
          status: 'LOBBY',
          lastActivityAt: { lte: cutoff },
        },
        select: { id: true },
      });

      const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
      const hostTransferStore =
        deps.hostTransferStore ?? defaultHostTransferStore;
      const lobbyChatStore = deps.lobbyChatStore ?? defaultLobbyChatStore;
      const socialRateLimitStore =
        deps.socialRateLimitStore ?? defaultSocialRateLimitStore;
      const drawingStreamService =
        deps.drawingStreamService ?? defaultDrawingStreamService;

      for (const candidate of candidates) {
        if (this.isShuttingDown) {
          break;
        }

        const closed = await prisma.$transaction(async (tx) => {
          await lockRoomForUpdate(tx, candidate.id);

          const txRoom = await tx.room.findUnique({
            where: { id: candidate.id },
            select: {
              id: true,
              status: true,
              closedAt: true,
              lastActivityAt: true,
            },
          });

          if (
            !txRoom ||
            txRoom.closedAt !== null ||
            txRoom.status !== 'LOBBY' ||
            txRoom.lastActivityAt.getTime() > cutoff.getTime()
          ) {
            return false;
          }

          await tx.room.update({
            where: { id: candidate.id },
            data: { closedAt: now },
          });

          return true;
        });

        if (!closed) {
          continue;
        }

        closedRoomIds.push(candidate.id);
        this.clearRoomState(candidate.id);
        joinRequestStore.cancelRequestsByRoom(candidate.id);
        lobbyChatStore.clearRoom(candidate.id);
        socialRateLimitStore.clearRoom(candidate.id);
        drawingStreamService.clearRoom(candidate.id);
        deps.onRoomClosedCleanup?.(candidate.id);
        const cancelledTransfer = hostTransferStore.cancelTransferByRoom(
          candidate.id,
        );

        if (deps.io) {
          if (cancelledTransfer) {
            deps.io.to(roomChannel(candidate.id)).emit(
              SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
              roomHostTransferCancelledPayloadSchema.parse({
                hostTransfer: cancelledTransfer,
              }),
            );
          }

          deps.io.to(roomChannel(candidate.id)).emit(
            SOCKET_EVENTS.ROOM_CLOSED,
            roomClosedPayloadSchema.parse({
              roomId: candidate.id,
              reason: 'inactive',
            }),
          );
          await deps.io
            .in(roomChannel(candidate.id))
            .socketsLeave(roomChannel(candidate.id));
        }
      }

      return closedRoomIds;
    } finally {
      this.cleanupInFlight = false;
    }
  }

  /**
   * Deletes closed rooms whose retention grace has elapsed (cascading temporary
   * memberships, matches, rounds, submissions, and evaluations while preserving
   * Reports via ON DELETE SET NULL) and clears any lingering room-scoped state.
   */
  async purgeClosedRooms(
    deps: RoomLifecycleDeps & { closedRetentionMs?: number } = {},
  ): Promise<number> {
    if (this.isShuttingDown) {
      return 0;
    }
    const prisma = deps.prisma ?? this.tryGetPrisma();
    if (!prisma) {
      return 0;
    }
    const now = deps.now ? deps.now() : new Date();
    const retentionMs = deps.closedRetentionMs ?? CLOSED_ROOM_PURGE_GRACE_MS;
    const cutoff = new Date(now.getTime() - retentionMs);

    const closedRooms = await prisma.room.findMany({
      where: {
        closedAt: { not: null, lte: cutoff },
      },
      select: { id: true },
    });

    if (closedRooms.length === 0) {
      return 0;
    }

    const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
    const hostTransferStore =
      deps.hostTransferStore ?? defaultHostTransferStore;
    const lobbyChatStore = deps.lobbyChatStore ?? defaultLobbyChatStore;
    const socialRateLimitStore =
      deps.socialRateLimitStore ?? defaultSocialRateLimitStore;
    const drawingStreamService =
      deps.drawingStreamService ?? defaultDrawingStreamService;

    let deletedCount = 0;
    for (const room of closedRooms) {
      const deleted = await prisma.room.deleteMany({
        where: { id: room.id, closedAt: { not: null, lte: cutoff } },
      });
      deletedCount += deleted.count;
      this.clearRoomState(room.id);
      joinRequestStore.cancelRequestsByRoom(room.id);
      hostTransferStore.cancelTransferByRoom(room.id);
      lobbyChatStore.clearRoom(room.id);
      socialRateLimitStore.clearRoom(room.id);
      drawingStreamService.clearRoom(room.id);
      deps.onRoomClosedCleanup?.(room.id);
    }

    return deletedCount;
  }

  private async runMaintenanceSweep(deps: RoomLifecycleDeps): Promise<void> {
    await this.cleanupInactiveLobbies(deps);
    await this.purgeClosedRooms(deps);
    const prisma = deps.prisma ?? this.tryGetPrisma();
    if (prisma?.report) {
      await cleanupExpiredReports({
        prisma: { report: prisma.report },
        now: deps.now,
      });
    }
  }

  /**
   * Starts periodic 15-minute lobby inactivity sweeps and runs an initial sweep
   * to discover expired lobbies after a server restart.
   */
  startInactivitySweep(
    deps: RoomLifecycleDeps = {},
    intervalMs: number = INACTIVITY_SWEEP_INTERVAL_MS,
  ): void {
    this.isShuttingDown = false;
    if (this.sweepTimer) {
      return;
    }

    void this.runMaintenanceSweep(deps).catch((error) => {
      console.error('[lifecycle] initial inactivity sweep failed:', error);
    });

    this.sweepTimer = setInterval(() => {
      void this.runMaintenanceSweep(deps).catch((error) => {
        console.error('[lifecycle] inactivity sweep failed:', error);
      });
    }, intervalMs);
    this.sweepTimer.unref?.();
  }

  clearAll(): void {
    this.isShuttingDown = true;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const entry of this.graceEntries.values()) {
      clearTimeout(entry.timer);
    }
    this.graceEntries.clear();
    this.tempHostByRoom.clear();
    this.activeSocketByGuest.clear();
    this.disconnectedGuests.clear();
    this.guestOperationQueues.clear();
  }

  private async applyDisconnectAndTempHost(
    roomId: string,
    guestId: string,
    prisma: RoomLifecyclePrismaClient,
  ): Promise<RoomState | null> {
    return prisma.$transaction(async (tx) => {
      await lockRoomForUpdate(tx, roomId);

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      if (!txRoom || txRoom.closedAt !== null || txRoom.status !== 'LOBBY') {
        return null;
      }

      const isActiveMember = txRoom.memberships.some(
        (m) => m.guestId === guestId,
      );
      if (!isActiveMember || !this.disconnectedGuests.has(guestId)) {
        return null;
      }

      if (txRoom.hostId === guestId) {
        const connectedOther = txRoom.memberships.find(
          (m) =>
            m.guestId !== guestId && !this.disconnectedGuests.has(m.guestId),
        );
        if (connectedOther) {
          this.tempHostByRoom.set(roomId, {
            originalHostId: guestId,
            tempHostId: connectedOther.guestId,
          });
          const updatedRoom = await tx.room.update({
            where: { id: roomId },
            data: { hostId: connectedOther.guestId },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });
          return mapRoomToState(updatedRoom, (id) =>
            this.getConnectionStatus(id),
          );
        }
      }

      return mapRoomToState(txRoom, (id) => this.getConnectionStatus(id));
    });
  }

  private async restoreHostOrFetchRoomState(
    roomId: string,
    guestId: string,
    prisma: RoomLifecyclePrismaClient,
  ): Promise<RoomState | null> {
    return prisma.$transaction(async (tx) => {
      await lockRoomForUpdate(tx, roomId);

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      if (!txRoom || txRoom.closedAt !== null || txRoom.status !== 'LOBBY') {
        return null;
      }

      const isActiveMember = txRoom.memberships.some(
        (m) => m.guestId === guestId,
      );
      if (!isActiveMember) {
        return null;
      }

      const temp = this.tempHostByRoom.get(roomId);
      if (temp && temp.originalHostId === guestId) {
        this.tempHostByRoom.delete(roomId);
        if (txRoom.hostId === temp.tempHostId) {
          const updatedRoom = await tx.room.update({
            where: { id: roomId },
            data: { hostId: guestId },
            include: ACTIVE_MEMBERSHIPS_INCLUDE,
          });
          return mapRoomToState(updatedRoom, (id) =>
            this.getConnectionStatus(id),
          );
        }
      }

      return mapRoomToState(txRoom, (id) => this.getConnectionStatus(id));
    });
  }

  private tryGetPrisma(): RoomLifecyclePrismaClient | null {
    try {
      return getPrismaClient();
    } catch {
      return null;
    }
  }
}

export const defaultRoomLifecycleManager = new RoomLifecycleManager();
