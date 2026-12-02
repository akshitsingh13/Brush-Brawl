import {
  approveJoinRequestResponseSchema,
  createRoomRequestSchema,
  joinRequestParamsSchema,
  joinRequestResponseSchema,
  joinRoomRequestSchema,
  rejectJoinRequestResponseSchema,
  roomResponseSchema,
} from '@draw-battle/shared';
import { Router, type Request, type Response } from 'express';
import {
  createRequireGuestAuth,
  getAuthenticatedGuest,
} from '../../middleware/requireGuestAuth.js';
import type { TypedSocketServer } from '../../sockets/channels.js';
import type { GuestPrismaClient } from '../guest/guest.service.js';
import type { JoinRequestStore } from './joinRequests.store.js';
import {
  approveJoinRequest,
  createRoom,
  rejectJoinRequest,
  requestJoinRoom,
  type RoomsCreatePrismaClient,
  type RoomsPrismaClient,
} from './rooms.service.js';

export interface RoomsRouterOptions {
  isProduction: boolean;
  prisma?: GuestPrismaClient &
    Partial<RoomsCreatePrismaClient> &
    Partial<RoomsPrismaClient>;
  joinRequestStore?: JoinRequestStore;
  getSocketServer?: () => TypedSocketServer | undefined;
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
  const roomsCreatePrisma =
    options.prisma && 'room' in options.prisma && options.prisma.room
      ? (options.prisma as RoomsCreatePrismaClient)
      : undefined;
  const roomsPrisma =
    options.prisma &&
    'room' in options.prisma &&
    options.prisma.room &&
    'roomMembership' in options.prisma &&
    options.prisma.roomMembership &&
    '$transaction' in options.prisma &&
    options.prisma.$transaction
      ? (options.prisma as RoomsPrismaClient)
      : undefined;

  router.post('/', requireGuestAuth, async (req: Request, res: Response) => {
    const guest = getAuthenticatedGuest(req);
    const body = createRoomRequestSchema.parse(req.body ?? {});

    const room = await createRoom(guest, body.settings, {
      prisma: roomsCreatePrisma,
      io: options.getSocketServer?.(),
    });

    res.status(201).json(roomResponseSchema.parse({ room }));
  });

  router.post(
    '/join',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const body = joinRoomRequestSchema.parse(req.body ?? {});

      const joinRequest = await requestJoinRoom(guest, body.code, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        io: options.getSocketServer?.(),
      });

      res.status(201).json(joinRequestResponseSchema.parse({ joinRequest }));
    },
  );

  router.post(
    '/:roomId/join-requests/:requestId/approve',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const params = joinRequestParamsSchema.parse(req.params);

      const result = await approveJoinRequest(guest, params, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(approveJoinRequestResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/join-requests/:requestId/reject',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const params = joinRequestParamsSchema.parse(req.params);

      const result = await rejectJoinRequest(guest, params, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(rejectJoinRequestResponseSchema.parse(result));
    },
  );

  return router;
}
