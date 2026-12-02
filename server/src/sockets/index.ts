import type { Server as HttpServer } from 'node:http';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@draw-battle/shared';
import { Server as SocketIOServer, type DefaultEventsMap } from 'socket.io';
import type { GuestPrismaClient } from '../modules/guest/guest.service.js';
import { createSocketAuthMiddleware, type SocketData } from './middleware.js';

const DEFAULT_CLIENT_ORIGIN = 'http://localhost:5173';

export interface CreateSocketServerOptions {
  clientOrigin?: string;
  prisma?: GuestPrismaClient;
}

export type TypedSocketServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  DefaultEventsMap,
  SocketData
>;

/**
 * Attaches an authenticated, typed Socket.IO server to the shared HTTP server.
 */
export function createSocketServer(
  httpServer: HttpServer,
  options: CreateSocketServerOptions = {},
): TypedSocketServer {
  const clientOrigin = options.clientOrigin ?? DEFAULT_CLIENT_ORIGIN;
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

  io.on('connection', (socket) => {
    console.info(
      `[socket] connected: ${socket.id} (guest: ${socket.data.guest.guestId})`,
    );

    socket.on('disconnect', (reason) => {
      console.info(
        `[socket] disconnected: ${socket.id} (guest: ${socket.data.guest.guestId}, ${reason})`,
      );
    });
  });

  return io;
}
