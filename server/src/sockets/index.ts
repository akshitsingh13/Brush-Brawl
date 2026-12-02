import type { Server as HttpServer } from 'node:http';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@draw-battle/shared';
import { Server as SocketIOServer, type DefaultEventsMap } from 'socket.io';
import { getPrismaClient } from '../database/prisma.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { GuestPrismaClient } from '../modules/guest/guest.service.js';
import {
  defaultJoinRequestStore,
  type JoinRequestStore,
} from '../modules/rooms/joinRequests.store.js';
import {
  guestChannel,
  roomChannel,
  type TypedSocketServer,
} from './channels.js';
import { createSocketAuthMiddleware, type SocketData } from './middleware.js';

export { guestChannel, roomChannel, type TypedSocketServer };

const DEFAULT_CLIENT_ORIGIN = 'http://localhost:5173';

export interface CreateSocketServerOptions {
  clientOrigin?: string;
  prisma?: GuestPrismaClient & Partial<Pick<PrismaClient, 'roomMembership'>>;
  joinRequestStore?: JoinRequestStore;
}

/**
 * Attaches an authenticated, typed Socket.IO server to the shared HTTP server.
 */
export function createSocketServer(
  httpServer: HttpServer,
  options: CreateSocketServerOptions = {},
): TypedSocketServer {
  const clientOrigin = options.clientOrigin ?? DEFAULT_CLIENT_ORIGIN;
  const joinRequestStore = options.joinRequestStore ?? defaultJoinRequestStore;
  const activeSocketsByGuest = new Map<string, Set<string>>();

  const io: TypedSocketServer = new SocketIOServer<
    ClientToServerEvents,
    ServerToClientEvents,
    DefaultEventsMap,
    SocketData
  >(httpServer, {
    cors: {
      origin: clientOrigin,
      credentials: true,
    },
  });

  io.use(createSocketAuthMiddleware({ prisma: options.prisma }));

  io.on('connection', async (socket) => {
    const guestId = socket.data.guest.guestId;
    let socketIds = activeSocketsByGuest.get(guestId);
    if (!socketIds) {
      socketIds = new Set<string>();
      activeSocketsByGuest.set(guestId, socketIds);
    }
    socketIds.add(socket.id);

    socket.on('disconnect', (reason) => {
      const currentSockets = activeSocketsByGuest.get(guestId);
      if (currentSockets) {
        currentSockets.delete(socket.id);
        if (currentSockets.size === 0) {
          activeSocketsByGuest.delete(guestId);
          joinRequestStore.cancelRequestsByRequester(guestId);
        }
      }

      console.info(
        `[socket] disconnected: ${socket.id} (guest: ${guestId}, ${reason})`,
      );
    });

    await socket.join(guestChannel(guestId));

    try {
      const membershipClient =
        options.prisma !== undefined
          ? 'roomMembership' in options.prisma
            ? options.prisma.roomMembership
            : undefined
          : getPrismaClient().roomMembership;

      if (membershipClient && typeof membershipClient.findMany === 'function') {
        const memberships = await membershipClient.findMany({
          where: {
            guestId,
            leftAt: null,
            room: { closedAt: null },
          },
          select: { roomId: true },
        });
        for (const membership of memberships) {
          await socket.join(roomChannel(membership.roomId));
        }
      }
    } catch (error) {
      console.error(
        `[socket] failed to restore room channels for guest ${guestId}:`,
        error,
      );
    }

    console.info(`[socket] connected: ${socket.id} (guest: ${guestId})`);
  });

  io.engine?.on('close', () => {
    activeSocketsByGuest.clear();
  });

  return io;
}
