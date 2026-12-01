import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';

/**
 * Attaches a Socket.IO server to the shared HTTP server.
 */
export function createSocketServer(httpServer: HttpServer): SocketIOServer {
  const io = new SocketIOServer(httpServer);

  io.on('connection', (socket) => {
    console.info(`[socket] connected: ${socket.id}`);

    socket.on('disconnect', (reason) => {
      console.info(`[socket] disconnected: ${socket.id} (${reason})`);
    });
  });

  return io;
}
