import {
  createGuestRequestSchema,
  guestResponseSchema,
  guestSessionResponseSchema,
} from '@draw-battle/shared';
import { Router, type Request, type Response } from 'express';
import {
  createGuestSession,
  restoreGuestSession,
  type GuestPrismaClient,
} from './guest.service.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  parseCookies,
} from './guest.tokens.js';

export interface GuestRouterOptions {
  isProduction: boolean;
  prisma?: GuestPrismaClient;
}

/**
 * Mounts M1.1 guest creation and session restoration endpoints under /api/guest.
 */
export function createGuestRouter(options: GuestRouterOptions): Router {
  const router = Router();

  router.post('/', async (req: Request, res: Response) => {
    const input = createGuestRequestSchema.parse(req.body);
    const cookies = parseCookies(req.headers.cookie);
    const existingToken = cookies[GUEST_SESSION_COOKIE_NAME];

    const result = await createGuestSession(input, existingToken, {
      prisma: options.prisma,
    });

    res.setHeader(
      'Set-Cookie',
      buildSessionCookieHeader(result.rawToken, options.isProduction),
    );
    res
      .status(result.created ? 201 : 200)
      .json(guestResponseSchema.parse({ guest: result.guest }));
  });

  router.get('/session', async (req: Request, res: Response) => {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[GUEST_SESSION_COOKIE_NAME];

    const result = await restoreGuestSession(rawToken, {
      prisma: options.prisma,
    });

    if (result.clearCookie) {
      res.setHeader(
        'Set-Cookie',
        buildClearSessionCookieHeader(options.isProduction),
      );
    } else if (result.refreshedToken) {
      res.setHeader(
        'Set-Cookie',
        buildSessionCookieHeader(result.refreshedToken, options.isProduction),
      );
    }

    res
      .status(200)
      .json(guestSessionResponseSchema.parse({ guest: result.guest }));
  });

  return router;
}
