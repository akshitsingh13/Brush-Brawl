import type {
  ClientToServerEvents,
  GuestIdentity,
  ServerToClientEvents,
} from '@draw-battle/shared';
import type { DefaultEventsMap, Socket } from 'socket.io';
import {
  restoreGuestSession,
  type GuestPrismaClient,
} from '../modules/guest/guest.service.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  parseCookies,
} from '../modules/guest/guest.tokens.js';

export interface SocketData {
  guest: GuestIdentity;
}

export type TypedSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  DefaultEventsMap,
  SocketData
>;

export interface SocketAuthMiddlewareOptions {
  prisma?: GuestPrismaClient;
}

/**
 * Socket.IO handshake authentication middleware using the db_guest_session cookie.
 * Reuses restoreGuestSession() and never trusts client-supplied guest IDs.
 */
export function createSocketAuthMiddleware(
  options: SocketAuthMiddlewareOptions = {},
) {
  return async (
    socket: TypedSocket,
    next: (err?: Error) => void,
  ): Promise<void> => {
    try {
      const cookies = parseCookies(socket.handshake.headers.cookie);
      const rawToken = cookies[GUEST_SESSION_COOKIE_NAME];

      const result = await restoreGuestSession(rawToken, {
        prisma: options.prisma,
      });

      if (!result.guest) {
        next(new Error('UNAUTHORIZED'));
        return;
      }

      socket.data.guest = result.guest;
      next();
    } catch {
      next(new Error('INTERNAL_ERROR'));
    }
  };
}
