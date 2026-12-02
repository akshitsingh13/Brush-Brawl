import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@draw-battle/shared';
import type { DefaultEventsMap, Server as SocketIOServer } from 'socket.io';
import type { SocketData } from './middleware.js';

export type TypedSocketServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  DefaultEventsMap,
  SocketData
>;

export function guestChannel(guestId: string): string {
  return `guest:${guestId}`;
}

export function roomChannel(roomId: string): string {
  return `room:${roomId}`;
}
