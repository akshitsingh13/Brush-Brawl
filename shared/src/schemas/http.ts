import { z } from 'zod';
import { avatarSchema, guestIdentitySchema, usernameSchema } from './guest.js';
import { roomCodeSchema, roomSettingsSchema, roomStateSchema } from './room.js';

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
