import {
  acceptHostTransferResponseSchema,
  approveJoinRequestResponseSchema,
  declineHostTransferResponseSchema,
  hostTransferParamsSchema,
  hostTransferResolutionSchema,
  hostTransferResponseSchema,
  joinRequestParamsSchema,
  joinRequestResolutionSchema,
  kickPlayerRequestSchema,
  kickPlayerResponseSchema,
  leaveRoomResponseSchema,
  MAX_PLAYERS_PER_ROOM,
  rejectJoinRequestResponseSchema,
  requestHostTransferBodySchema,
  roomClosedPayloadSchema,
  roomCodeSchema,
  roomHostTransferAcceptedPayloadSchema,
  roomHostTransferCancelledPayloadSchema,
  roomHostTransferDeclinedPayloadSchema,
  roomHostTransferExpiredPayloadSchema,
  roomHostTransferRequestedPayloadSchema,
  roomIdParamsSchema,
  roomJoinApprovedPayloadSchema,
  roomJoinExpiredPayloadSchema,
  roomJoinRejectedPayloadSchema,
  roomJoinRequestedPayloadSchema,
  roomKickedPayloadSchema,
  roomResponseSchema,
  roomSettingsSchema,
  roomStateSchema,
  roomUpdatedPayloadSchema,
  setRoomJoinOpenRequestSchema,
  SOCKET_EVENTS,
  type AcceptHostTransferResponse,
  type ApproveJoinRequestResponse,
  type DeclineHostTransferResponse,
  type GuestIdentity,
  type HostTransferParams,
  type JoinRequestParams,
  type KickPlayerResponse,
  type LeaveRoomResponse,
  type PendingHostTransfer,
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
  defaultHostTransferStore,
  type HostTransferStore,
} from './hostTransfer.store.js';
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

export interface RoomMutationDeps {
  prisma?: RoomsPrismaClient;
  joinRequestStore?: JoinRequestStore;
  hostTransferStore?: HostTransferStore;
  now?: () => Date;
  io?: TypedSocketServer;
}

export interface HostTransferDeps {
  prisma?: RoomsPrismaClient;
  hostTransferStore?: HostTransferStore;
  now?: () => Date;
  io?: TypedSocketServer;
}

export interface RegenerateRoomCodeDeps extends RoomMutationDeps {
  generateCode?: () => string;
}

const ACTIVE_MEMBERSHIPS_INCLUDE = {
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
    orderBy: { joinedAt: 'asc' as const },
  },
};

async function lockRoomForUpdate(tx: unknown, roomId: string): Promise<void> {
  const rawTx = tx as { $queryRaw?: PrismaClient['$queryRaw'] };
  if (typeof rawTx.$queryRaw === 'function') {
    await rawTx.$queryRaw`SELECT id FROM "Room" WHERE id = ${roomId} FOR UPDATE`;
  }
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

/**
 * Leaves a room idempotently. Transfers host ownership if the host leaves with
 * one remaining member, or closes the room if no active members remain.
 */
export async function leaveRoom(
  guest: GuestIdentity,
  rawRoomId: string,
  deps: RoomMutationDeps = {},
): Promise<LeaveRoomResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });

  const txResult = await prisma.$transaction(async (tx) => {
    await lockRoomForUpdate(tx, roomId);

    const txRoom = await tx.room.findUnique({
      where: { id: roomId },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    if (!txRoom) {
      throw new AppError(404, 'NOT_FOUND', 'Room not found.');
    }

    if (txRoom.closedAt !== null) {
      return { closed: true, room: null, wasActiveMember: false };
    }

    const activeMembership = txRoom.memberships.find(
      (m) => m.guestId === guest.guestId,
    );
    if (!activeMembership) {
      const priorMembership = await tx.roomMembership.findUnique({
        where: {
          roomId_guestId: {
            roomId,
            guestId: guest.guestId,
          },
        },
      });
      if (!priorMembership) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You are not a member of this room.',
        );
      }
      return {
        closed: false,
        room: mapRoomToState(txRoom),
        wasActiveMember: false,
      };
    }

    await tx.roomMembership.update({
      where: {
        roomId_guestId: {
          roomId,
          guestId: guest.guestId,
        },
      },
      data: {
        leftAt: now,
        isReady: false,
      },
    });

    const remainingMembers = txRoom.memberships.filter(
      (m) => m.guestId !== guest.guestId,
    );

    if (remainingMembers.length === 0) {
      await tx.room.update({
        where: { id: roomId },
        data: {
          closedAt: now,
          lastActivityAt: now,
        },
      });
      return { closed: true, room: null, wasActiveMember: true };
    }

    const nextHostId =
      txRoom.hostId === guest.guestId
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
      closed: false,
      room: mapRoomToState(updatedRoom),
      wasActiveMember: true,
    };
  });

  if (txResult.wasActiveMember) {
    const cancelledTransfer = hostTransferStore.cancelTransferByRoom(roomId);
    if (cancelledTransfer && deps.io) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }
  }

  if (txResult.wasActiveMember) {
    const cancelledTransfer = hostTransferStore.cancelTransferByRoom(roomId);
    if (cancelledTransfer && deps.io) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }
  }

  if (txResult.closed) {
    joinRequestStore.cancelRequestsByRoom(roomId);
    if (deps.io && txResult.wasActiveMember) {
      deps.io
        .to(roomChannel(roomId))
        .emit(
          SOCKET_EVENTS.ROOM_CLOSED,
          roomClosedPayloadSchema.parse({ roomId, reason: 'empty' }),
        );
      await deps.io.in(roomChannel(roomId)).socketsLeave(roomChannel(roomId));
    }
  } else if (txResult.room && txResult.wasActiveMember && deps.io) {
    await deps.io
      .in(guestChannel(guest.guestId))
      .socketsLeave(roomChannel(roomId));
    deps.io
      .to(roomChannel(roomId))
      .emit(
        SOCKET_EVENTS.ROOM_UPDATED,
        roomUpdatedPayloadSchema.parse({ room: txResult.room }),
      );
  }

  return leaveRoomResponseSchema.parse({
    roomId,
    closed: txResult.closed,
    room: txResult.room,
  });
}

/**
 * Allows the room host to kick another active member while in LOBBY.
 * Resets remaining player's readiness if the kicked player was ready.
 */
export async function kickPlayer(
  host: GuestIdentity,
  rawRoomId: string,
  rawTargetGuestId: string,
  deps: RoomMutationDeps = {},
): Promise<KickPlayerResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { guestId: targetGuestId } = kickPlayerRequestSchema.parse({
    guestId: rawTargetGuestId,
  });

  if (targetGuestId === host.guestId) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'You cannot kick yourself from the room.',
    );
  }

  const roomState = await prisma.$transaction(async (tx) => {
    await lockRoomForUpdate(tx, roomId);

    const txRoom = await tx.room.findUnique({
      where: { id: roomId },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    if (!txRoom || txRoom.closedAt !== null) {
      throw new AppError(404, 'NOT_FOUND', 'Room not found.');
    }

    if (txRoom.hostId !== host.guestId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only the room host can kick players.',
      );
    }

    if (txRoom.status !== 'LOBBY') {
      throw new AppError(
        409,
        'CONFLICT',
        'Players can only be kicked while in the lobby.',
      );
    }

    const targetMembership = txRoom.memberships.find(
      (m) => m.guestId === targetGuestId,
    );
    if (!targetMembership) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Player is not an active member of this room.',
      );
    }

    await tx.roomMembership.update({
      where: {
        roomId_guestId: {
          roomId,
          guestId: targetGuestId,
        },
      },
      data: {
        leftAt: now,
        isReady: false,
      },
    });

    if (targetMembership.isReady) {
      const remainingMembers = txRoom.memberships.filter(
        (m) => m.guestId !== targetGuestId,
      );
      for (const member of remainingMembers) {
        if (member.isReady) {
          await tx.roomMembership.update({
            where: {
              roomId_guestId: {
                roomId,
                guestId: member.guestId,
              },
            },
            data: {
              isReady: false,
            },
          });
        }
      }
    }

    const updatedRoom = await tx.room.update({
      where: { id: roomId },
      data: {
        lastActivityAt: now,
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    return mapRoomToState(updatedRoom);
  });

  const cancelledTransfer = hostTransferStore.cancelTransferByRoom(roomId);

  if (deps.io) {
    if (cancelledTransfer) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }

    if (cancelledTransfer) {
      deps.io.to(roomChannel(roomId)).emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
        roomHostTransferCancelledPayloadSchema.parse({
          hostTransfer: cancelledTransfer,
        }),
      );
    }

    await deps.io
      .in(guestChannel(targetGuestId))
      .socketsLeave(roomChannel(roomId));
    deps.io
      .to(guestChannel(targetGuestId))
      .emit(
        SOCKET_EVENTS.ROOM_KICKED,
        roomKickedPayloadSchema.parse({ roomId }),
      );
    deps.io
      .to(roomChannel(roomId))
      .emit(
        SOCKET_EVENTS.ROOM_UPDATED,
        roomUpdatedPayloadSchema.parse({ room: roomState }),
      );
  }

  return kickPlayerResponseSchema.parse({
    kickedGuestId: targetGuestId,
    room: roomState,
  });
}

/**
 * Allows the room host to regenerate the room code in LOBBY,
 * invalidating the old code and cancelling pending join requests for the room.
 */
export async function regenerateRoomCode(
  host: GuestIdentity,
  rawRoomId: string,
  deps: RegenerateRoomCodeDeps = {},
): Promise<RoomState> {
  const prisma = deps.prisma ?? getPrismaClient();
  const joinRequestStore = deps.joinRequestStore ?? defaultJoinRequestStore;
  const generateCode = deps.generateCode ?? generateRoomCode;
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });

  let roomState: RoomState | null = null;

  for (let attempt = 1; attempt <= MAX_ROOM_CODE_ATTEMPTS; attempt++) {
    const code = generateCode();

    try {
      roomState = await prisma.$transaction(async (tx) => {
        await lockRoomForUpdate(tx, roomId);

        const txRoom = await tx.room.findUnique({
          where: { id: roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        if (!txRoom || txRoom.closedAt !== null) {
          throw new AppError(404, 'NOT_FOUND', 'Room not found.');
        }

        if (txRoom.hostId !== host.guestId) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'Only the room host can regenerate the room code.',
          );
        }

        if (txRoom.status !== 'LOBBY') {
          throw new AppError(
            409,
            'CONFLICT',
            'Room code can only be regenerated while in the lobby.',
          );
        }

        const updatedRoom = await tx.room.update({
          where: { id: roomId },
          data: {
            code,
            lastActivityAt: now,
          },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });

        return mapRoomToState(updatedRoom);
      });
      break;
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

  if (!roomState) {
    throw new AppError(
      503,
      'INTERNAL_ERROR',
      'Unable to allocate a unique room code. Please try again.',
    );
  }

  joinRequestStore.cancelRequestsByRoom(roomId);

  if (deps.io) {
    deps.io
      .to(roomChannel(roomId))
      .emit(
        SOCKET_EVENTS.ROOM_UPDATED,
        roomUpdatedPayloadSchema.parse({ room: roomState }),
      );
  }

  return roomState;
}

/**
 * Allows the room host to enable or disable joining while in LOBBY.
 */
export async function setRoomJoinOpen(
  host: GuestIdentity,
  rawRoomId: string,
  rawJoinOpen: boolean,
  deps: RoomMutationDeps = {},
): Promise<RoomState> {
  const prisma = deps.prisma ?? getPrismaClient();
  const now = deps.now ? deps.now() : new Date();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { joinOpen } = setRoomJoinOpenRequestSchema.parse({
    joinOpen: rawJoinOpen,
  });

  const roomState = await prisma.$transaction(async (tx) => {
    await lockRoomForUpdate(tx, roomId);

    const txRoom = await tx.room.findUnique({
      where: { id: roomId },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    if (!txRoom || txRoom.closedAt !== null) {
      throw new AppError(404, 'NOT_FOUND', 'Room not found.');
    }

    if (txRoom.hostId !== host.guestId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only the room host can update room access.',
      );
    }

    if (txRoom.status !== 'LOBBY') {
      throw new AppError(
        409,
        'CONFLICT',
        'Room access can only be changed while in the lobby.',
      );
    }

    const updatedRoom = await tx.room.update({
      where: { id: roomId },
      data: {
        joinOpen,
        lastActivityAt: now,
      },
      include: ACTIVE_MEMBERSHIPS_INCLUDE,
    });

    return mapRoomToState(updatedRoom);
  });

  if (deps.io) {
    deps.io
      .to(roomChannel(roomId))
      .emit(
        SOCKET_EVENTS.ROOM_UPDATED,
        roomUpdatedPayloadSchema.parse({ room: roomState }),
      );
  }

  return roomState;
}

/**
 * Initiates a confirmed manual host transfer in LOBBY to the other active room member.
 * Only one pending transfer may exist per room.
 */
export async function requestHostTransfer(
  host: GuestIdentity,
  rawRoomId: string,
  rawTargetGuestId: string,
  deps: HostTransferDeps = {},
): Promise<PendingHostTransfer> {
  const prisma = deps.prisma ?? getPrismaClient();
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { targetGuestId } = requestHostTransferBodySchema.parse({
    targetGuestId: rawTargetGuestId,
  });

  if (targetGuestId === host.guestId) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'You cannot transfer host ownership to yourself.',
    );
  }

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: ACTIVE_MEMBERSHIPS_INCLUDE,
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  if (room.hostId !== host.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the room host can initiate a host transfer.',
    );
  }

  if (room.status !== 'LOBBY') {
    throw new AppError(
      409,
      'CONFLICT',
      'Host transfer is only permitted while in the lobby.',
    );
  }

  const targetActive = room.memberships.some(
    (m) => m.guestId === targetGuestId,
  );
  if (!targetActive) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Target player is not an active member of this room.',
    );
  }

  const pending = hostTransferStore.createTransfer(
    {
      roomId,
      fromHostGuestId: host.guestId,
      toGuestId: targetGuestId,
      onExpire: deps.io
        ? (resolution) => {
            deps.io?.to(roomChannel(roomId)).emit(
              SOCKET_EVENTS.ROOM_HOST_TRANSFER_EXPIRED,
              roomHostTransferExpiredPayloadSchema.parse({
                hostTransfer: resolution,
              }),
            );
          }
        : undefined,
    },
    nowMs,
  );

  if (deps.io) {
    deps.io.to(guestChannel(targetGuestId)).emit(
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED,
      roomHostTransferRequestedPayloadSchema.parse({
        hostTransfer: pending,
      }),
    );
  }

  return hostTransferResponseSchema.parse({ hostTransfer: pending })
    .hostTransfer;
}

/**
 * Allows the intended target member to accept a pending host transfer,
 * atomically updating Room.hostId inside a locked transaction.
 */
export async function acceptHostTransfer(
  guest: GuestIdentity,
  params: HostTransferParams,
  deps: HostTransferDeps = {},
): Promise<AcceptHostTransferResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId, transferId } = hostTransferParamsSchema.parse(params);

  const pending = hostTransferStore.getPendingTransfer(transferId, nowMs);
  if (!pending || pending.roomId !== roomId) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found or has expired.',
    );
  }

  if (pending.toGuestId !== guest.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the invited player can respond to this host transfer.',
    );
  }

  const handle = hostTransferStore.beginResolution(transferId, nowMs);
  if (!handle) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found or has expired.',
    );
  }

  if (handle.transfer.roomId !== roomId) {
    handle.rollback(deps.now ? deps.now().getTime() : Date.now());
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found for this room.',
    );
  }

  try {
    const updatedRoom = await prisma.$transaction(async (tx) => {
      await lockRoomForUpdate(tx, roomId);

      const txRoom = await tx.room.findUnique({
        where: { id: roomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      if (!txRoom || txRoom.closedAt !== null) {
        throw new AppError(404, 'NOT_FOUND', 'Room not found.');
      }

      if (txRoom.status !== 'LOBBY') {
        throw new AppError(
          409,
          'CONFLICT',
          'Host transfer is only permitted while in the lobby.',
        );
      }

      if (txRoom.hostId !== handle.transfer.fromHostGuestId) {
        throw new AppError(409, 'CONFLICT', 'Room host has already changed.');
      }

      const targetStillActive = txRoom.memberships.some(
        (m) => m.guestId === guest.guestId,
      );
      if (!targetStillActive) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You are no longer an active member of this room.',
        );
      }

      const hostStillActive = txRoom.memberships.some(
        (m) => m.guestId === handle.transfer.fromHostGuestId,
      );
      if (!hostStillActive) {
        throw new AppError(
          409,
          'CONFLICT',
          'Original host is no longer in this room.',
        );
      }

      return tx.room.update({
        where: { id: roomId },
        data: {
          hostId: guest.guestId,
          lastActivityAt: now,
        },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });
    });

    handle.commit();

    const resolution = hostTransferResolutionSchema.parse({
      transferId: handle.transfer.transferId,
      roomId: handle.transfer.roomId,
      fromHostGuestId: handle.transfer.fromHostGuestId,
      toGuestId: handle.transfer.toGuestId,
      status: 'ACCEPTED',
    });

    const response = acceptHostTransferResponseSchema.parse({
      hostTransfer: resolution,
      room: mapRoomToState(updatedRoom),
    });

    if (deps.io) {
      deps.io
        .to(roomChannel(roomId))
        .emit(
          SOCKET_EVENTS.ROOM_HOST_TRANSFER_ACCEPTED,
          roomHostTransferAcceptedPayloadSchema.parse(response),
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
 * Allows the intended target member to decline a pending host transfer,
 * leaving the current host unchanged.
 */
export async function declineHostTransfer(
  guest: GuestIdentity,
  params: HostTransferParams,
  deps: HostTransferDeps = {},
): Promise<DeclineHostTransferResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const hostTransferStore = deps.hostTransferStore ?? defaultHostTransferStore;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const { roomId, transferId } = hostTransferParamsSchema.parse(params);

  const pending = hostTransferStore.getPendingTransfer(transferId, nowMs);
  if (!pending || pending.roomId !== roomId) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found or has expired.',
    );
  }

  if (pending.toGuestId !== guest.guestId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the invited player can respond to this host transfer.',
    );
  }

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    select: { id: true, closedAt: true },
  });
  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  const declined = hostTransferStore.declineTransfer(transferId, nowMs);
  if (!declined) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'Host transfer request not found or has expired.',
    );
  }

  const response = declineHostTransferResponseSchema.parse({
    hostTransfer: declined,
  });

  if (deps.io) {
    deps.io
      .to(roomChannel(roomId))
      .emit(
        SOCKET_EVENTS.ROOM_HOST_TRANSFER_DECLINED,
        roomHostTransferDeclinedPayloadSchema.parse(response),
      );
  }

  return response;
}
