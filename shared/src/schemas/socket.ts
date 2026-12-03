import { z } from 'zod';
import { CHAT_MESSAGE_MAX_LENGTH, SOCKET_EVENTS } from '../constants/index.js';
import type { ApiErrorResponse } from './error.js';
import {
  hostTransferResolutionSchema,
  joinRequestResolutionSchema,
  lobbyChatMessageSchema,
  pendingHostTransferSchema,
  pendingJoinRequestSchema,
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

export const roomJoinRequestedPayloadSchema = z.object({
  joinRequest: pendingJoinRequestSchema,
});

export type RoomJoinRequestedPayload = z.infer<
  typeof roomJoinRequestedPayloadSchema
>;

export const roomJoinApprovedPayloadSchema = z.object({
  joinRequest: joinRequestResolutionSchema,
  room: roomStateSchema,
});

export type RoomJoinApprovedPayload = z.infer<
  typeof roomJoinApprovedPayloadSchema
>;

export const roomJoinRejectedPayloadSchema = z.object({
  joinRequest: joinRequestResolutionSchema,
  cooldownUntil: z.iso.datetime(),
});

export type RoomJoinRejectedPayload = z.infer<
  typeof roomJoinRejectedPayloadSchema
>;

export const roomJoinExpiredPayloadSchema = z.object({
  joinRequest: joinRequestResolutionSchema,
});

export type RoomJoinExpiredPayload = z.infer<
  typeof roomJoinExpiredPayloadSchema
>;

export const roomClosedPayloadSchema = z.object({
  roomId: z.string().min(1),
  reason: z.enum(['empty', 'inactive']),
});

export type RoomClosedPayload = z.infer<typeof roomClosedPayloadSchema>;

export const roomKickedPayloadSchema = z.object({
  roomId: z.string().min(1),
});

export type RoomKickedPayload = z.infer<typeof roomKickedPayloadSchema>;

export const roomHostTransferRequestedPayloadSchema = z.object({
  hostTransfer: pendingHostTransferSchema,
});

export type RoomHostTransferRequestedPayload = z.infer<
  typeof roomHostTransferRequestedPayloadSchema
>;

export const roomHostTransferAcceptedPayloadSchema = z.object({
  hostTransfer: hostTransferResolutionSchema,
  room: roomStateSchema,
});

export type RoomHostTransferAcceptedPayload = z.infer<
  typeof roomHostTransferAcceptedPayloadSchema
>;

export const roomHostTransferDeclinedPayloadSchema = z.object({
  hostTransfer: hostTransferResolutionSchema,
});

export type RoomHostTransferDeclinedPayload = z.infer<
  typeof roomHostTransferDeclinedPayloadSchema
>;

export const roomHostTransferCancelledPayloadSchema = z.object({
  hostTransfer: hostTransferResolutionSchema,
});

export type RoomHostTransferCancelledPayload = z.infer<
  typeof roomHostTransferCancelledPayloadSchema
>;

export const roomHostTransferExpiredPayloadSchema = z.object({
  hostTransfer: hostTransferResolutionSchema,
});

export type RoomHostTransferExpiredPayload = z.infer<
  typeof roomHostTransferExpiredPayloadSchema
>;

export const chatSendPayloadSchema = z.object({
  roomId: z.string().min(1),
  text: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty.')
    .max(
      CHAT_MESSAGE_MAX_LENGTH,
      `Message must be at most ${CHAT_MESSAGE_MAX_LENGTH} characters.`,
    ),
});

export type ChatSendPayload = z.infer<typeof chatSendPayloadSchema>;

export const chatMessagePayloadSchema = z.object({
  message: lobbyChatMessageSchema,
});

export type ChatMessagePayload = z.infer<typeof chatMessagePayloadSchema>;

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
  [SOCKET_EVENTS.ROOM_LEAVE]: (ack?: (response: SocketAck) => void) => void;
  [SOCKET_EVENTS.PLAYER_READY]: (
    payload: PlayerReadyPayload,
    ack?: (response: SocketAck<PlayerUpdatedPayload>) => void,
  ) => void;
  [SOCKET_EVENTS.CHAT_SEND]: (
    payload: ChatSendPayload,
    ack?: (response: SocketAck<ChatMessagePayload>) => void,
  ) => void;
}

export interface ServerToClientEvents {
  [SOCKET_EVENTS.ROOM_CREATED]: (payload: RoomUpdatedPayload) => void;
  [SOCKET_EVENTS.ROOM_JOINED]: (payload: RoomUpdatedPayload) => void;
  [SOCKET_EVENTS.ROOM_UPDATED]: (payload: RoomUpdatedPayload) => void;
  [SOCKET_EVENTS.ROOM_JOIN_REQUESTED]: (
    payload: RoomJoinRequestedPayload,
  ) => void;
  [SOCKET_EVENTS.ROOM_JOIN_APPROVED]: (
    payload: RoomJoinApprovedPayload,
  ) => void;
  [SOCKET_EVENTS.ROOM_JOIN_REJECTED]: (
    payload: RoomJoinRejectedPayload,
  ) => void;
  [SOCKET_EVENTS.ROOM_JOIN_EXPIRED]: (payload: RoomJoinExpiredPayload) => void;
  [SOCKET_EVENTS.ROOM_CLOSED]: (payload: RoomClosedPayload) => void;
  [SOCKET_EVENTS.ROOM_KICKED]: (payload: RoomKickedPayload) => void;
  [SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED]: (
    payload: RoomHostTransferRequestedPayload,
  ) => void;
  [SOCKET_EVENTS.ROOM_HOST_TRANSFER_ACCEPTED]: (
    payload: RoomHostTransferAcceptedPayload,
  ) => void;
  [SOCKET_EVENTS.ROOM_HOST_TRANSFER_DECLINED]: (
    payload: RoomHostTransferDeclinedPayload,
  ) => void;
  [SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED]: (
    payload: RoomHostTransferCancelledPayload,
  ) => void;
  [SOCKET_EVENTS.ROOM_HOST_TRANSFER_EXPIRED]: (
    payload: RoomHostTransferExpiredPayload,
  ) => void;
  [SOCKET_EVENTS.PLAYER_UPDATED]: (payload: PlayerUpdatedPayload) => void;
  [SOCKET_EVENTS.CHAT_MESSAGE]: (payload: ChatMessagePayload) => void;
  [SOCKET_EVENTS.ERROR]: (payload: ApiErrorResponse) => void;
}
