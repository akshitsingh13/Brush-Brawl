import type { GuestIdentity } from '@draw-battle/shared';
import type { NextFunction, Request, Response } from 'express';
import { AppError } from './errorHandler.js';
import {
  restoreGuestSession,
  type GuestPrismaClient,
} from '../modules/guest/guest.service.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  parseCookies,
} from '../modules/guest/guest.tokens.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      guest?: GuestIdentity;
    }
  }
}

export interface RequireGuestAuthOptions {
  isProduction?: boolean;
  prisma?: GuestPrismaClient;
}

/**
 * Returns the authenticated guest attached by requireGuestAuth, or throws 401.
 */
export function getAuthenticatedGuest(req: Request): GuestIdentity {
  if (!req.guest) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
  }
  return req.guest;
}

/**
 * Express middleware that authenticates requests using the db_guest_session HttpOnly cookie.
 * Never trusts client-supplied guest IDs in headers, query params, or request bodies.
 */
export function createRequireGuestAuth(options: RequireGuestAuthOptions = {}) {
  const isProduction = options.isProduction ?? false;

  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[GUEST_SESSION_COOKIE_NAME];

      const result = await restoreGuestSession(rawToken, {
        prisma: options.prisma,
      });

      if (!result.guest) {
        if (result.clearCookie) {
          res.setHeader(
            'Set-Cookie',
            buildClearSessionCookieHeader(isProduction),
          );
        }
        next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
        return;
      }

      req.guest = result.guest;

      if (result.refreshedToken) {
        res.setHeader(
          'Set-Cookie',
          buildSessionCookieHeader(result.refreshedToken, isProduction),
        );
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
