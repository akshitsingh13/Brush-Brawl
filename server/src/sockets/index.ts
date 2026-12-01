import type { Server as HttpServer } from 'node:http';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@draw-battle/shared';
import { Server as SocketIOServer } from 'socket.io';

const DEFAULT_CLIENT_ORIGIN = 'http://localhost:5173';

export interface CreateSocketServerOptions {
  clientOrigin?: string;
}

export type TypedSocketServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents
>;

/**
 * Attaches a typed Socket.IO server to the shared HTTP server.
 */
export function createSocketServer(
  httpServer: HttpServer,
  options: CreateSocketServerOptions = {},
): TypedSocketServer {
  const clientOrigin = options.clientOrigin ?? DEFAULT_CLIENT_ORIGIN;
  const io: TypedSocketServer = new SocketIOServer<
    ClientToServerEvents,
    ServerToClientEvents
  >(httpServer, {
    cors: {
      origin: clientOrigin,
      credentials: true,
    },
  });

  io.on('connection', (socket) => {
    console.info(`[socket] connected: ${socket.id}`);

    socket.on('disconnect', (reason) => {
      console.info(`[socket] disconnected: ${socket.id} (${reason})`);
    });
  });

  return io;
}
