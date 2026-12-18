import {
  avatarSchema,
  guestIdentitySchema,
  type CreateGuestRequest,
  type GuestIdentity,
  type RoomState,
  type UpdateGuestProfileRequest,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import type { TypedSocketServer } from '../../sockets/channels.js';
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
  GUEST_SESSION_TTL_MS,
  generateSessionToken,
  hashSessionToken,
} from './guest.tokens.js';

export type GuestPrismaClient = Pick<PrismaClient, 'guest'> &
  Partial<Pick<PrismaClient, 'room' | 'roomMembership' | '$transaction'>>;

export interface GuestServiceDeps {
  prisma?: GuestPrismaClient;
  now?: Date;
  io?: TypedSocketServer;
  lifecycleManager?: RoomLifecycleManager;
}

export interface CreateGuestSessionResult {
  created: boolean;
  guest: GuestIdentity;
  rawToken: string;
}

export interface RestoreGuestSessionResult {
  guest: GuestIdentity | null;
  clearCookie: boolean;
  refreshedToken?: string;
}

function toGuestIdentity(record: {
  id: string;
  username: string;
  avatar: string;
}): GuestIdentity {
  return guestIdentitySchema.parse({
    guestId: record.id,
    username: record.username,
    avatar: avatarSchema.parse(record.avatar),
  });
}

export function isGuestSessionExpired(
  lastSeenAt: Date,
  now: Date = new Date(),
): boolean {
  return now.getTime() - lastSeenAt.getTime() > GUEST_SESSION_TTL_MS;
}

/**
 * Creates a new guest identity and session token, or returns the existing
 * valid guest without overwriting username or avatar if a valid session exists.
 */
export async function createGuestSession(
  input: CreateGuestRequest,
  existingToken?: string,
  deps: GuestServiceDeps = {},
): Promise<CreateGuestSessionResult> {
  const prisma = deps.prisma ?? getPrismaClient();
  const now = deps.now ?? new Date();

  if (existingToken) {
    const existingHash = hashSessionToken(existingToken);
    const existing = await prisma.guest.findUnique({
      where: { sessionTokenHash: existingHash },
    });

    if (existing && !isGuestSessionExpired(existing.lastSeenAt, now)) {
      const refreshed = await prisma.guest.update({
        where: { id: existing.id },
        data: { lastSeenAt: now },
      });

      return {
        created: false,
        guest: toGuestIdentity(refreshed),
        rawToken: existingToken,
      };
    }
  }

  const rawToken = generateSessionToken();
  const sessionTokenHash = hashSessionToken(rawToken);

  const created = await prisma.guest.create({
    data: {
      username: input.username,
      avatar: input.avatar,
      sessionTokenHash,
      lastSeenAt: now,
    },
  });

  return {
    created: true,
    guest: toGuestIdentity(created),
    rawToken,
  };
}

/**
 * Restores a guest session from a raw cookie token using 7-day sliding expiry.
 * Returns { guest: null, clearCookie: true } when the token is unknown or expired.
 */
export async function restoreGuestSession(
  rawToken: string | undefined,
  deps: GuestServiceDeps = {},
): Promise<RestoreGuestSessionResult> {
  if (!rawToken) {
    return {
      guest: null,
      clearCookie: false,
    };
  }

  const prisma = deps.prisma ?? getPrismaClient();
  const now = deps.now ?? new Date();
  const sessionTokenHash = hashSessionToken(rawToken);

  const existing = await prisma.guest.findUnique({
    where: { sessionTokenHash },
  });

  if (!existing || isGuestSessionExpired(existing.lastSeenAt, now)) {
    return {
      guest: null,
      clearCookie: true,
    };
  }

  const refreshed = await prisma.guest.update({
    where: { id: existing.id },
    data: { lastSeenAt: now },
  });

  return {
    guest: toGuestIdentity(refreshed),
    clearCookie: false,
    refreshedToken: rawToken,
  };
}

export interface UpdateGuestProfileResult {
  guest: GuestIdentity;
  room: RoomState | null;
}

/**
 * Updates an authenticated guest's username and preset avatar.
 * Allowed outside rooms or while in a LOBBY room (enforcing room-level
 * username uniqueness and broadcasting room:updated to the other player).
 */
export async function updateGuestProfile(
  guest: GuestIdentity,
  input: UpdateGuestProfileRequest,
  deps: GuestServiceDeps = {},
): Promise<UpdateGuestProfileResult> {
  const prisma = deps.prisma ?? getPrismaClient();
  const now = deps.now ?? new Date();
  const lifecycleManager = deps.lifecycleManager ?? defaultRoomLifecycleManager;

  const runUpdate = async (
    tx: Pick<PrismaClient, 'guest'> &
      Partial<Pick<PrismaClient, 'room' | 'roomMembership'>>,
  ): Promise<UpdateGuestProfileResult> => {
    let activeRoomId: string | null = null;
    if (tx.roomMembership) {
      const memberships = await tx.roomMembership.findMany({
        where: {
          guestId: guest.guestId,
          leftAt: null,
          room: { closedAt: null },
        },
        orderBy: { joinedAt: 'desc' },
        select: { roomId: true },
      });
      activeRoomId = memberships[0]?.roomId ?? null;
    }

    if (activeRoomId && tx.room) {
      await lockRoomForUpdate(tx, activeRoomId);

      const txRoom = await tx.room.findUnique({
        where: { id: activeRoomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });

      if (txRoom && txRoom.closedAt === null) {
        if (txRoom.status !== 'LOBBY') {
          throw new AppError(
            409,
            'CONFLICT',
            'Profile can only be edited while in the lobby.',
          );
        }

        const nextUsernameLower = input.username.toLowerCase();
        const collision = txRoom.memberships.some(
          (m) =>
            m.guestId !== guest.guestId &&
            m.guest.username.toLowerCase() === nextUsernameLower,
        );
        if (collision) {
          throw new AppError(
            409,
            'CONFLICT',
            'A player with this username is already in the room.',
          );
        }
      } else {
        activeRoomId = null;
      }
    }

    const updatedGuest = await tx.guest.update({
      where: { id: guest.guestId },
      data: {
        username: input.username,
        avatar: input.avatar,
        lastSeenAt: now,
      },
    });

    let updatedRoomState: RoomState | null = null;
    if (activeRoomId && tx.room) {
      const refreshedRoom = await tx.room.findUnique({
        where: { id: activeRoomId },
        include: ACTIVE_MEMBERSHIPS_INCLUDE,
      });
      if (refreshedRoom && refreshedRoom.closedAt === null) {
        updatedRoomState = mapRoomToState(refreshedRoom, (id) =>
          lifecycleManager.getConnectionStatus(id),
        );
      }
    }

    return {
      guest: toGuestIdentity(updatedGuest),
      room: updatedRoomState,
    };
  };

  const result =
    typeof prisma.$transaction === 'function'
      ? await prisma.$transaction((tx) => runUpdate(tx))
      : await runUpdate(prisma);

  if (result.room && deps.io) {
    emitRoomUpdated(deps.io, result.room.id, result.room);
  }

  return result;
}
