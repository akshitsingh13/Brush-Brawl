import { z } from 'zod';
import { SOCKET_EVENTS } from '../constants/index.js';
import type { ApiErrorResponse } from './error.js';
import {
  playerStateSchema,
  roomCodeSchema,
  roomSettingsSchema,
  roomStateSchema,
} from './room.js';

export const roomCreatePayloadSchema = z.object({
  settings: roomSettingsSchema.optional(),
});

export type RoomCreatePayload = z.infer<typeof roomCreatePayloadSchema>;

export const roomJoinPayloadSchema = z.object({
  code: roomCodeSchema,
});

export type RoomJoinPayload = z.infer<typeof roomJoinPayloadSchema>;

export const playerReadyPayloadSchema = z.object({
  isReady: z.boolean(),
});

export type PlayerReadyPayload = z.infer<typeof playerReadyPayloadSchema>;

export const roomUpdatedPayloadSchema = z.object({
  room: roomStateSchema,
});

export type RoomUpdatedPayload = z.infer<typeof roomUpdatedPayloadSchema>;

export const playerUpdatedPayloadSchema = z.object({
  player: playerStateSchema,
});

export type PlayerUpdatedPayload = z.infer<typeof playerUpdatedPayloadSchema>;

export type SocketAck<T = void> =
  | (T extends void ? { ok: true } : { ok: true; data: T })
  | ({ ok: false } & ApiErrorResponse);

export interface ClientToServerEvents {
  [SOCKET_EVENTS.ROOM_CREATE]: (
    payload: RoomCreatePayload,
    ack?: (response: SocketAck<RoomUpdatedPayload>) => void,
  ) => void;
  [SOCKET_EVENTS.ROOM_JOIN]: (
    payload: RoomJoinPayload,
    ack?: (response: SocketAck<RoomUpdatedPayload>) => void,
  ) => void;
  [SOCKET_EVENTS.ROOM_LEAVE]: (
    ack?: (response: SocketAck) => void,
  ) => void;
  [SOCKET_EVENTS.PLAYER_READY]: (
    payload: PlayerReadyPayload,
    ack?: (response: SocketAck<PlayerUpdatedPayload>) => void,
  ) => void;
}

export interface ServerToClientEvents {
  [SOCKET_EVENTS.ROOM_CREATED]: (payload: RoomUpdatedPayload) => void;
  [SOCKET_EVENTS.ROOM_JOINED]: (payload: RoomUpdatedPayload) => void;
  [SOCKET_EVENTS.ROOM_UPDATED]: (payload: RoomUpdatedPayload) => void;
  [SOCKET_EVENTS.PLAYER_UPDATED]: (payload: PlayerUpdatedPayload) => void;
  [SOCKET_EVENTS.ERROR]: (payload: ApiErrorResponse) => void;
}
