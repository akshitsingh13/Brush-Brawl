import {
  acceptHostTransferResponseSchema,
  approveJoinRequestResponseSchema,
  createRoomRequestSchema,
  declineHostTransferResponseSchema,
  hostTransferParamsSchema,
  hostTransferResponseSchema,
  joinRequestParamsSchema,
  joinRequestResponseSchema,
  joinRoomRequestSchema,
  kickPlayerRequestSchema,
  kickPlayerResponseSchema,
  leaveRoomResponseSchema,
  rejectJoinRequestResponseSchema,
  requestHostTransferBodySchema,
  roomIdParamsSchema,
  roomResponseSchema,
  setRoomJoinOpenRequestSchema,
} from '@draw-battle/shared';
import { Router, type Request, type Response } from 'express';
import {
  createRequireGuestAuth,
  getAuthenticatedGuest,
} from '../../middleware/requireGuestAuth.js';
import type { TypedSocketServer } from '../../sockets/channels.js';
import type { GuestPrismaClient } from '../guest/guest.service.js';
import type { HostTransferStore } from './hostTransfer.store.js';
import type { JoinRequestStore } from './joinRequests.store.js';
import {
  acceptHostTransfer,
  approveJoinRequest,
  createRoom,
  declineHostTransfer,
  kickPlayer,
  leaveRoom,
  regenerateRoomCode,
  rejectJoinRequest,
  requestHostTransfer,
  requestJoinRoom,
  setRoomJoinOpen,
  type RoomsCreatePrismaClient,
  type RoomsPrismaClient,
} from './rooms.service.js';

export interface RoomsRouterOptions {
  isProduction: boolean;
  prisma?: GuestPrismaClient &
    Partial<RoomsCreatePrismaClient> &
    Partial<RoomsPrismaClient>;
  joinRequestStore?: JoinRequestStore;
  hostTransferStore?: HostTransferStore;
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

  router.post(
    '/:roomId/leave',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);

      const result = await leaveRoom(guest, roomId, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        hostTransferStore: options.hostTransferStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(leaveRoomResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/kick',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = kickPlayerRequestSchema.parse(req.body ?? {});

      const result = await kickPlayer(guest, roomId, body.guestId, {
        prisma: roomsPrisma,
        hostTransferStore: options.hostTransferStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(kickPlayerResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/regenerate-code',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);

      const room = await regenerateRoomCode(guest, roomId, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(roomResponseSchema.parse({ room }));
    },
  );

  router.post(
    '/:roomId/join-open',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = setRoomJoinOpenRequestSchema.parse(req.body ?? {});

      const room = await setRoomJoinOpen(guest, roomId, body.joinOpen, {
        prisma: roomsPrisma,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(roomResponseSchema.parse({ room }));
    },
  );

  router.post(
    '/:roomId/host-transfer',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = requestHostTransferBodySchema.parse(req.body ?? {});

      const hostTransfer = await requestHostTransfer(
        guest,
        roomId,
        body.targetGuestId,
        {
          prisma: roomsPrisma,
          hostTransferStore: options.hostTransferStore,
          io: options.getSocketServer?.(),
        },
      );

      res.status(201).json(hostTransferResponseSchema.parse({ hostTransfer }));
    },
  );

  router.post(
    '/:roomId/host-transfer/:transferId/accept',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const params = hostTransferParamsSchema.parse(req.params);

      const result = await acceptHostTransfer(guest, params, {
        prisma: roomsPrisma,
        hostTransferStore: options.hostTransferStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(acceptHostTransferResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/host-transfer/:transferId/decline',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const params = hostTransferParamsSchema.parse(req.params);

      const result = await declineHostTransfer(guest, params, {
        prisma: roomsPrisma,
        hostTransferStore: options.hostTransferStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(declineHostTransferResponseSchema.parse(result));
    },
  );

  return router;
}
