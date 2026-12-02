import { z } from 'zod';
import { avatarSchema, guestIdentitySchema, usernameSchema } from './guest.js';
import {
  joinRequestResolutionSchema,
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
