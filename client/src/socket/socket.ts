import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@draw-battle/shared';
import { io, type Socket } from 'socket.io-client';

/**
 * Creates a typed Socket.IO client instance using the default /socket.io path
 * without connecting automatically.
 */
export function createClientSocket(): Socket<
  ServerToClientEvents,
  ClientToServerEvents
> {
  return io({
    autoConnect: false,
  });
}
