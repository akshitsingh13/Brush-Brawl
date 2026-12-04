import type { GuestIdentity, MatchStatus } from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';

export type RoomAuthorizationPrismaClient = Pick<PrismaClient, 'room'>;

export interface RoomAuthorizationOptions {
  requireHost?: boolean;
  allowedStatuses?: readonly MatchStatus[];
}

export interface AuthorizedRoomContext {
  room: {
    id: string;
    code: string;
    hostId: string;
    status: MatchStatus;
    closedAt: Date | null;
  };
  membership: {
    id: string;
    roomId: string;
    guestId: string;
    isReady: boolean;
    leftAt: Date | null;
  };
  isHost: boolean;
}

/**
 * Verifies against PostgreSQL that the authenticated guest holds an active
 * membership in an open room, and optionally enforces host role and room status.
 * Never trusts client-supplied guest IDs or roles.
 */
export async function authorizeRoomMember(
  prismaInput: RoomAuthorizationPrismaClient | undefined,
  guest: GuestIdentity | undefined | null,
  roomId: string,
  options: RoomAuthorizationOptions = {},
): Promise<AuthorizedRoomContext> {
  if (!guest || !guest.guestId) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }

  const normalizedRoomId = typeof roomId === 'string' ? roomId.trim() : '';
  if (!normalizedRoomId) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Room ID is required.');
  }

  const prisma = prismaInput ?? getPrismaClient();
  const room = await prisma.room.findUnique({
    where: { id: normalizedRoomId },
    include: {
      memberships: {
        where: { leftAt: null },
      },
    },
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room was not found or has closed.');
  }

  const membership = room.memberships.find(
    (entry) => entry.guestId === guest.guestId && entry.leftAt === null,
  );
  if (!membership) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'You are not an active member of this room.',
    );
  }

  const isHost = room.hostId === guest.guestId;
  if (options.requireHost && !isHost) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the room host can perform this action.',
    );
  }

  if (
    options.allowedStatuses &&
    !options.allowedStatuses.includes(room.status)
  ) {
    throw new AppError(
      409,
      'CONFLICT',
      'Room is not in a valid state for this action.',
    );
  }

  return {
    room: {
      id: room.id,
      code: room.code,
      hostId: room.hostId,
      status: room.status,
      closedAt: room.closedAt,
    },
    membership: {
      id: membership.id,
      roomId: membership.roomId,
      guestId: membership.guestId,
      isReady: membership.isReady,
      leftAt: membership.leftAt,
    },
    isHost,
  };
}

/**
 * Verifies active room membership before allowing a socket to join a room channel.
 */
export async function authorizeRoomChannelJoin(
  prismaInput: RoomAuthorizationPrismaClient | undefined,
  guest: GuestIdentity | undefined | null,
  roomId: string,
): Promise<AuthorizedRoomContext> {
  return authorizeRoomMember(prismaInput, guest, roomId);
}
