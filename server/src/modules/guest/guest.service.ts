import {
  avatarSchema,
  guestIdentitySchema,
  type CreateGuestRequest,
  type GuestIdentity,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import {
  GUEST_SESSION_TTL_MS,
  generateSessionToken,
  hashSessionToken,
} from './guest.tokens.js';

export type GuestPrismaClient = Pick<PrismaClient, 'guest'>;

export interface GuestServiceDeps {
  prisma?: GuestPrismaClient;
  now?: Date;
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
