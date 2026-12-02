import { z } from 'zod';
import { avatarSchema, guestIdentitySchema, usernameSchema } from './guest.js';
import {
  hostTransferResolutionSchema,
  joinRequestResolutionSchema,
  pendingHostTransferSchema,
  pendingJoinRequestSchema,
  roomCodeSchema,
  roomSettingsSchema,
  roomStateSchema,
} from './room.js';

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string().min(1),
  timestamp: z.iso.datetime(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const createGuestRequestSchema = z.object({
  username: usernameSchema,
  avatar: avatarSchema,
});

export type CreateGuestRequest = z.infer<typeof createGuestRequestSchema>;

export const guestResponseSchema = z.object({
  guest: guestIdentitySchema,
});

export type GuestResponse = z.infer<typeof guestResponseSchema>;

export const guestSessionResponseSchema = z.object({
  guest: guestIdentitySchema.nullable(),
});

export type GuestSessionResponse = z.infer<typeof guestSessionResponseSchema>;

export const createRoomRequestSchema = z.object({
  settings: roomSettingsSchema.optional(),
});

export type CreateRoomRequest = z.infer<typeof createRoomRequestSchema>;

export const joinRoomRequestSchema = z.object({
  code: roomCodeSchema,
});

export type JoinRoomRequest = z.infer<typeof joinRoomRequestSchema>;

export const roomResponseSchema = z.object({
  room: roomStateSchema,
});

export type RoomResponse = z.infer<typeof roomResponseSchema>;

export const joinRequestParamsSchema = z.object({
  roomId: z.string().min(1),
  requestId: z.string().min(1),
});

export type JoinRequestParams = z.infer<typeof joinRequestParamsSchema>;

export const joinRequestResponseSchema = z.object({
  joinRequest: pendingJoinRequestSchema,
});

export type JoinRequestResponse = z.infer<typeof joinRequestResponseSchema>;

export const approveJoinRequestResponseSchema = z.object({
  joinRequest: joinRequestResolutionSchema,
  room: roomStateSchema,
});

export type ApproveJoinRequestResponse = z.infer<
  typeof approveJoinRequestResponseSchema
>;

export const rejectJoinRequestResponseSchema = z.object({
  joinRequest: joinRequestResolutionSchema,
  cooldownUntil: z.iso.datetime(),
});

export type RejectJoinRequestResponse = z.infer<
  typeof rejectJoinRequestResponseSchema
>;

export const roomIdParamsSchema = z.object({
  roomId: z.string().min(1),
});

export type RoomIdParams = z.infer<typeof roomIdParamsSchema>;

export const leaveRoomResponseSchema = z.object({
  roomId: z.string().min(1),
  closed: z.boolean(),
  room: roomStateSchema.nullable(),
});

export type LeaveRoomResponse = z.infer<typeof leaveRoomResponseSchema>;

export const kickPlayerRequestSchema = z.object({
  guestId: z.string().min(1),
});

export type KickPlayerRequest = z.infer<typeof kickPlayerRequestSchema>;

export const kickPlayerResponseSchema = z.object({
  kickedGuestId: z.string().min(1),
  room: roomStateSchema,
});

export type KickPlayerResponse = z.infer<typeof kickPlayerResponseSchema>;

export const setRoomJoinOpenRequestSchema = z.object({
  joinOpen: z.boolean(),
});

export type SetRoomJoinOpenRequest = z.infer<
  typeof setRoomJoinOpenRequestSchema
>;

export const hostTransferParamsSchema = z.object({
  roomId: z.string().min(1),
  transferId: z.string().min(1),
});

export type HostTransferParams = z.infer<typeof hostTransferParamsSchema>;

export const requestHostTransferBodySchema = z.object({
  targetGuestId: z.string().min(1),
});

export type RequestHostTransferBody = z.infer<
  typeof requestHostTransferBodySchema
>;

export const hostTransferResponseSchema = z.object({
  hostTransfer: pendingHostTransferSchema,
});

export type HostTransferResponse = z.infer<typeof hostTransferResponseSchema>;

export const acceptHostTransferResponseSchema = z.object({
  hostTransfer: hostTransferResolutionSchema,
  room: roomStateSchema,
});

export type AcceptHostTransferResponse = z.infer<
  typeof acceptHostTransferResponseSchema
>;

export const declineHostTransferResponseSchema = z.object({
  hostTransfer: hostTransferResolutionSchema,
});

export type DeclineHostTransferResponse = z.infer<
  typeof declineHostTransferResponseSchema
>;
