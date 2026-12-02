import {
  approveJoinRequestResponseSchema,
  joinRequestParamsSchema,
  joinRequestResolutionSchema,
  MAX_PLAYERS_PER_ROOM,
  rejectJoinRequestResponseSchema,
  roomCodeSchema,
  roomJoinApprovedPayloadSchema,
  roomJoinExpiredPayloadSchema,
  roomJoinRejectedPayloadSchema,
  roomJoinRequestedPayloadSchema,
  roomResponseSchema,
  roomSettingsSchema,
  roomStateSchema,
  roomUpdatedPayloadSchema,
  SOCKET_EVENTS,
  type ApproveJoinRequestResponse,
  type GuestIdentity,
  type JoinRequestParams,
  type PendingJoinRequest,
  type RejectJoinRequestResponse,
  type RoomCode,
  type RoomSettings,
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
  defaultJoinRequestStore,
  LOBBY_INACTIVITY_TTL_MS,
  type JoinRequestStore,
} from './joinRequests.store.js';
import { generateRoomCode } from './room.code.js';

export const MAX_ROOM_CODE_ATTEMPTS = 5;

export const DEFAULT_ROOM_SETTINGS: RoomSettings = roomSettingsSchema.parse({
  difficulty: 'medium',
  rounds: 3,
  roundDurationSeconds: 60,
});

export type RoomsCreatePrismaClient = Pick<PrismaClient, 'room'>;

export type RoomsPrismaClient = Pick<
  PrismaClient,
  'room' | 'roomMembership' | '$transaction'
>;

export interface CreateRoomDeps {
  prisma?: RoomsCreatePrismaClient;
  generateCode?: () => string;
  io?: TypedSocketServer;
}

export interface JoinRoomDeps {
  prisma?: RoomsPrismaClient;
  joinRequestStore?: JoinRequestStore;
  now?: () => Date;
  io?: TypedSocketServer;
}

export interface ResolveJoinRequestDeps {
  prisma?: RoomsPrismaClient;
  joinRequestStore?: JoinRequestStore;
  now?: () => Date;
  io?: TypedSocketServer;
}

function isRoomCodeUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const candidate = error as {
    code?: unknown;
    meta?: {
      target?: unknown;
      driverAdapterError?: {
        cause?: {
          constraint?: {
            fields?: unknown;
            index?: unknown;
          };
        };
      };
    };
  };

  if (candidate.code !== 'P2002') {
    return false;
  }

  const target = candidate.meta?.target;
  if (Array.isArray(target) && target.includes('code')) {
    return true;
  }
  if (
    typeof target === 'string' &&
    (target.includes('code') || target.includes('Room_active_code_key'))
  ) {
    return true;
  }

  const constraint = candidate.meta?.driverAdapterError?.cause?.constraint;
  if (Array.isArray(constraint?.fields) && constraint.fields.includes('code')) {
    return true;
  }
  if (
    typeof constraint?.index === 'string' &&
    constraint.index.includes('Room_active_code_key')
  ) {
    return true;
  }

  return false;
}

/**
 * Creates a private room and the host's RoomMembership atomically,
 * retrying up to MAX_ROOM_CODE_ATTEMPTS on active room-code P2002 collisions.
 */
export async function createRoom(
  host: GuestIdentity,
  settings?: RoomSettings,
  deps: CreateRoomDeps = {},
): Promise<RoomState> {
  const prisma = deps.prisma ?? getPrismaClient();
  const generateCode = deps.generateCode ?? generateRoomCode;
  const resolvedSettings = roomSettingsSchema.parse(
    settings ?? DEFAULT_ROOM_SETTINGS,
  );

  for (let attempt = 1; attempt <= MAX_ROOM_CODE_ATTEMPTS; attempt++) {
    const code = generateCode();

    try {
      const created = await prisma.room.create({
        data: {
          code,
          hostId: host.guestId,
          status: 'LOBBY',
          joinOpen: true,
          difficulty: resolvedSettings.difficulty,
          rounds: resolvedSettings.rounds,
          roundDurationSeconds: resolvedSettings.roundDurationSeconds,
          memberships: {
            create: {
              guestId: host.guestId,
              isReady: false,
            },
          },
        },
        include: {
          memberships: true,
        },
      });

      const hostMembership = created.memberships.find(
        (m) => m.guestId === host.guestId,
      );

      const roomState = roomStateSchema.parse({
        id: created.id,
        code: created.code,
        status: created.status,
        settings: {
          difficulty: created.difficulty,
          rounds: created.rounds,
          roundDurationSeconds: created.roundDurationSeconds,
        },
        players: [
          {
            guestId: host.guestId,
            username: host.username,
            avatar: host.avatar,
            isHost: true,
            isReady: hostMembership?.isReady ?? false,
            connectionStatus: 'connected',
            score: 0,
          },
        ],
        hostId: created.hostId,
        joinOpen: created.joinOpen,
        createdAt: created.createdAt.toISOString(),
      });

      const parsedRoom = roomResponseSchema.parse({ room: roomState }).room;
      if (deps.io) {
        await deps.io
          .in(guestChannel(host.guestId))
          .socketsJoin(roomChannel(parsedRoom.id));
      }

      return parsedRoom;
    } catch (error) {
      if (isRoomCodeUniqueViolation(error)) {
        if (attempt < MAX_ROOM_CODE_ATTEMPTS) {
          continue;
        }
        throw new AppError(
          503,
          'INTERNAL_ERROR',
          'Unable to allocate a unique room code. Please try again.',
        );
      }
      throw error;
    }
  }

  throw new AppError(
    503,
    'INTERNAL_ERROR',
    'Unable to allocate a unique room code. Please try again.',
  );
}

interface ActiveRoomMembershipRecord {
  guestId: string;
  isReady: boolean;
  guest: {
    id: string;
    username: string;
    avatar: string;
  };
}

interface RoomWithActiveMemberships {
  id: string;
  code: string;
  hostId: string;
  status: string;
  joinOpen: boolean;
  difficulty: string;
  rounds: number;
  roundDurationSeconds: number;
  lastActivityAt: Date;
  closedAt: Date | null;
  createdAt: Date;
  memberships: ActiveRoomMembershipRecord[];
}

function assertRoomAcceptingJoin(
  room: RoomWithActiveMemberships | null,
  requester: Pick<GuestIdentity, 'guestId' | 'username'>,
  nowMs: number,
): asserts room is RoomWithActiveMemberships {
  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (nowMs - room.lastActivityAt.getTime() > LOBBY_INACTIVITY_TTL_MS) {
    throw new AppError(
      409,
      'CONFLICT',
      'This room has expired due to inactivity.',
    );
  }

  if (room.status !== 'LOBBY' || !room.joinOpen) {
    throw new AppError(
      409,
      'CONFLICT',
      'This room is not currently accepting join requests.',
    );
  }

  if (room.memberships.some((m) => m.guestId === requester.guestId)) {
    throw new AppError(409, 'CONFLICT', 'You are already in this room.');
  }

  if (room.memberships.length >= MAX_PLAYERS_PER_ROOM) {
    throw new AppError(409, 'CONFLICT', 'This room is full.');
  }

  const requesterUsernameLower = requester.username.toLowerCase();
  const hasUsernameCollision = room.memberships.some(
    (m) => m.guest.username.toLowerCase() === requesterUsernameLower,
  );
  if (hasUsernameCollision) {
    throw new AppError(
      409,
      'CONFLICT',
      'A player with this username is already in the room.',
    );
  }
}

function mapRoomToState(room: RoomWithActiveMemberships): RoomState {
  const roomState = roomStateSchema.parse({
    id: room.id,
    code: room.code,
    status: room.status,
    settings: {
      difficulty: room.difficulty,
      rounds: room.rounds,
      roundDurationSeconds: room.roundDurationSeconds,
    },
    players: room.memberships.map((membership) => ({
      guestId: membership.guest.id,
      username: membership.guest.username,
      avatar: membership.guest.avatar,
      isHost: membership.guest.id === room.hostId,
      isReady: membership.isReady,
      connectionStatus: 'connected',
      score: 0,
    })),
    hostId: room.hostId,
    joinOpen: room.joinOpen,
    createdAt: room.createdAt.toISOString(),
  });

  return roomResponseSchema.parse({ room: roomState }).room;
}

/**
 * Validates room eligibility and creates a 30-second pending join request.
 * Does not create a RoomMembership; membership is created only on host approval.
 */
export async function requestJoinRoom(
  requester: GuestIdentity,
  code: string,
  deps: JoinRoomDeps = {},
): Promise<PendingJoinRequest> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const normalizedCode = roomCodeSchema.parse(code);

  const room = await prisma.room.findFirst({
    where: {
      code: normalizedCode,
      closedAt: null,
    },
    include: {
      memberships: {
        where: { leftAt: null },
        include: {
          guest: {
            select: {
              id: true,
              username: true,
              avatar: true,
            },
          },
        },
        orderBy: { joinedAt: 'asc' },
      },
    },
  });

  assertRoomAcceptingJoin(room, requester, nowMs);

  const pending = joinRequestStore.createRequest(
    {
      roomId: room.id,
      roomCode: room.code as RoomCode,
      requester,
      onExpire: deps.io
        ? (resolution) => {
            deps.io
              ?.to(guestChannel(resolution.requesterGuestId))
              .emit(
                SOCKET_EVENTS.ROOM_JOIN_EXPIRED,
                roomJoinExpiredPayloadSchema.parse({ joinRequest: resolution }),
              );
          }
        : undefined,
    },
    nowMs,
  );

  if (deps.io) {
    deps.io
      .to(guestChannel(room.hostId))
      .emit(
        SOCKET_EVENTS.ROOM_JOIN_REQUESTED,
        roomJoinRequestedPayloadSchema.parse({ joinRequest: pending }),
      );
  }

  return pending;
}

/**
 * Authorizes the room host, atomically revalidates room state and capacity inside a transaction,
 * creates or reactivates the requester's RoomMembership, and resolves the pending join request.
 */
export async function approveJoinRequest(
  host: GuestIdentity,
  params: JoinRequestParams,
  deps: ResolveJoinRequestDeps = {},
): Promise<ApproveJoinRequestResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId, requestId } = joinRequestParamsSchema.parse(params);

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    select: { id: true, hostId: true, closedAt: true },
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (room.hostId !== host.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the room host can approve join requests.',
    );
  }

  const handle = joinRequestStore.beginResolution(requestId, nowMs);
  if (!handle) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found or has expired.',
    );
  }

  if (handle.request.roomId !== roomId) {
    handle.rollback();
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found for this room.',
    );
  }

  try {
    const updatedRoom = await prisma.$transaction(async (tx) => {
      const rawTx = tx as { $queryRaw?: PrismaClient['$queryRaw'] };
      if (typeof rawTx.$queryRaw === 'function') {
        await rawTx.$queryRaw`SELECT id FROM "Room" WHERE id = ${roomId} FOR UPDATE`;
      }

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: {
          memberships: {
            where: { leftAt: null },
            include: {
              guest: {
                select: {
                  id: true,
                  username: true,
                  avatar: true,
                },
              },
            },
            orderBy: { joinedAt: 'asc' },
          },
        },
      });

      if (txRoom && txRoom.hostId !== host.guestId) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Only the room host can approve join requests.',
        );
      }

      assertRoomAcceptingJoin(txRoom, handle.request.requester, nowMs);

      await tx.roomMembership.upsert({
        where: {
          roomId_guestId: {
            roomId,
            guestId: handle.request.requester.guestId,
          },
        },
        create: {
          roomId,
          guestId: handle.request.requester.guestId,
          isReady: false,
          joinedAt: now,
          leftAt: null,
        },
        update: {
          isReady: false,
          joinedAt: now,
          leftAt: null,
        },
      });

      return tx.room.update({
        where: { id: roomId },
        data: { lastActivityAt: now },
        include: {
          memberships: {
            where: { leftAt: null },
            include: {
              guest: {
                select: {
                  id: true,
                  username: true,
                  avatar: true,
                },
              },
            },
            orderBy: { joinedAt: 'asc' },
          },
        },
      });
    });

    handle.commit();

    const resolution = joinRequestResolutionSchema.parse({
      requestId: handle.request.requestId,
      roomId: handle.request.roomId,
      requesterGuestId: handle.request.requester.guestId,
      status: 'APPROVED',
    });

    const response = approveJoinRequestResponseSchema.parse({
      joinRequest: resolution,
      room: mapRoomToState(updatedRoom),
    });

    if (deps.io) {
      await deps.io
        .in(guestChannel(host.guestId))
        .socketsJoin(roomChannel(roomId));
      await deps.io
        .in(guestChannel(resolution.requesterGuestId))
        .socketsJoin(roomChannel(roomId));

      deps.io
        .to(guestChannel(resolution.requesterGuestId))
        .emit(
          SOCKET_EVENTS.ROOM_JOIN_APPROVED,
          roomJoinApprovedPayloadSchema.parse(response),
        );
      deps.io
        .to(roomChannel(roomId))
        .emit(
          SOCKET_EVENTS.ROOM_UPDATED,
          roomUpdatedPayloadSchema.parse({ room: response.room }),
        );
    }

    return response;
  } catch (error) {
    handle.rollback(deps.now ? deps.now().getTime() : Date.now());
    throw error;
  }
}

/**
 * Authorizes the room host and rejects a pending join request,
 * imposing a 2-minute cooldown for that (roomId, guestId) pair.
 */
export async function rejectJoinRequest(
  host: GuestIdentity,
  params: JoinRequestParams,
  deps: ResolveJoinRequestDeps = {},
): Promise<RejectJoinRequestResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId, requestId } = joinRequestParamsSchema.parse(params);

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    select: { id: true, hostId: true, closedAt: true },
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (room.hostId !== host.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the room host can reject join requests.',
    );
  }

  const pending = joinRequestStore.getPendingRequest(requestId, nowMs);
  if (!pending) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found or has expired.',
    );
  }

  if (pending.roomId !== roomId) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found for this room.',
    );
  }

  const rejected = joinRequestStore.rejectRequest(requestId, nowMs);
  if (!rejected) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Join request not found or has expired.',
    );
  }

  const response = rejectJoinRequestResponseSchema.parse({
    joinRequest: rejected.resolution,
    cooldownUntil: rejected.cooldownUntil,
  });

  if (deps.io) {
    deps.io
      .to(guestChannel(response.joinRequest.requesterGuestId))
      .emit(
        SOCKET_EVENTS.ROOM_JOIN_REJECTED,
        roomJoinRejectedPayloadSchema.parse(response),
      );
  }

  return response;
}
