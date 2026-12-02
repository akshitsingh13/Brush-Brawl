import {
  createRoomRequestSchema,
  roomResponseSchema,
} from '@draw-battle/shared';
import { Router, type Request, type Response } from 'express';
import {
  createRequireGuestAuth,
  getAuthenticatedGuest,
} from '../../middleware/requireGuestAuth.js';
import type { GuestPrismaClient } from '../guest/guest.service.js';
import { createRoom, type RoomsPrismaClient } from './rooms.service.js';

export interface RoomsRouterOptions {
  isProduction: boolean;
  prisma?: GuestPrismaClient & Partial<RoomsPrismaClient>;
}

/**
 * Mounts authenticated room endpoints under /api/rooms.
 */
export function createRoomsRouter(options: RoomsRouterOptions): Router {
  const router = Router();
  const requireGuestAuth = createRequireGuestAuth({
    isProduction: options.isProduction,
    prisma: options.prisma,
  });
  const roomsPrisma =
    options.prisma && 'room' in options.prisma && options.prisma.room
      ? (options.prisma as RoomsPrismaClient)
      : undefined;

  router.post('/', requireGuestAuth, async (req: Request, res: Response) => {
    const guest = getAuthenticatedGuest(req);
    const body = createRoomRequestSchema.parse(req.body ?? {});

    const room = await createRoom(guest, body.settings, {
      prisma: roomsPrisma,
    });

    res.status(201).json(roomResponseSchema.parse({ room }));
  });

  return router;
}
