import { z } from 'zod';
import {
  CHAT_MESSAGE_MAX_LENGTH,
  DIFFICULTIES,
  MATCH_STATUSES,
  MAX_PLAYERS_PER_ROOM,
  ROOM_CODE_LENGTH,
  ROOM_CODE_REGEX,
  ROUND_DURATION_MAX_SECONDS,
  ROUND_DURATION_MIN_SECONDS,
} from '../constants/index.js';
import { avatarSchema, guestIdentitySchema, usernameSchema } from './guest.js';

export const roomCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    ROOM_CODE_REGEX,
    `Room code must be ${ROOM_CODE_LENGTH} characters excluding O, 0, I, and 1`,
  );

export type RoomCode = z.infer<typeof roomCodeSchema>;

export const difficultySchema = z.enum(DIFFICULTIES);

export type Difficulty = z.infer<typeof difficultySchema>;

export const roundCountSchema = z.union([z.literal(3), z.literal(5)]);

export type RoundCount = z.infer<typeof roundCountSchema>;

export const roomSettingsSchema = z.object({
  difficulty: difficultySchema,
  rounds: roundCountSchema,
  roundDurationSeconds: z
    .number()
    .int()
    .min(ROUND_DURATION_MIN_SECONDS)
    .max(ROUND_DURATION_MAX_SECONDS),
});

export type RoomSettings = z.infer<typeof roomSettingsSchema>;

export const playerConnectionStatusSchema = z.enum([
  'connected',
  'disconnected',
]);

export type PlayerConnectionStatus = z.infer<
  typeof playerConnectionStatusSchema
>;

export const playerStateSchema = z.object({
  guestId: z.string().min(1),
  username: usernameSchema,
  avatar: avatarSchema,
  isHost: z.boolean(),
  isReady: z.boolean(),
  connectionStatus: playerConnectionStatusSchema,
  score: z.number().int().min(0),
});

export type PlayerState = z.infer<typeof playerStateSchema>;

export const matchStatusSchema = z.enum(MATCH_STATUSES);

export type MatchStatus = z.infer<typeof matchStatusSchema>;

export const roomStateSchema = z
  .object({
    id: z.string().min(1),
    code: roomCodeSchema,
    status: matchStatusSchema,
    settings: roomSettingsSchema,
    players: z.array(playerStateSchema).max(MAX_PLAYERS_PER_ROOM),
    hostId: z.string().min(1),
    joinOpen: z.boolean(),
    currentRoundNumber: z.number().int().min(0).optional(),
    createdAt: z.iso.datetime(),
  })
  .superRefine((room, ctx) => {
    const seenGuestIds = new Set<string>();
    let hostPlayerFound = false;

    for (let index = 0; index < room.players.length; index++) {
      const player = room.players[index];
      if (!player) {
        continue;
      }

      if (seenGuestIds.has(player.guestId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['players', index, 'guestId'],
          message: 'Player guestId must be unique within a room',
        });
      } else {
        seenGuestIds.add(player.guestId);
      }

      if (player.guestId === room.hostId) {
        if (!player.isHost) {
          ctx.addIssue({
            code: 'custom',
            path: ['players', index, 'isHost'],
            message: 'Player matching hostId must have isHost set to true',
          });
        } else {
          hostPlayerFound = true;
        }
      } else if (player.isHost) {
        ctx.addIssue({
          code: 'custom',
          path: ['players', index, 'isHost'],
          message:
            'Only the player matching hostId may have isHost set to true',
        });
      }
    }

    if (!hostPlayerFound) {
      ctx.addIssue({
        code: 'custom',
        path: ['hostId'],
        message:
          'hostId must match a player in the room with isHost set to true',
      });
    }
  });

export type RoomState = z.infer<typeof roomStateSchema>;

export const joinRequestStatusSchema = z.enum([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
]);

export type JoinRequestStatus = z.infer<typeof joinRequestStatusSchema>;

export const pendingJoinRequestSchema = z.object({
  requestId: z.string().min(1),
  roomId: z.string().min(1),
  roomCode: roomCodeSchema,
  requester: guestIdentitySchema,
  status: z.literal('PENDING'),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});

export type PendingJoinRequest = z.infer<typeof pendingJoinRequestSchema>;

export const joinRequestResolutionSchema = z.object({
  requestId: z.string().min(1),
  roomId: z.string().min(1),
  requesterGuestId: z.string().min(1),
  status: z.enum(['APPROVED', 'REJECTED', 'EXPIRED']),
});

export type JoinRequestResolution = z.infer<typeof joinRequestResolutionSchema>;

export const hostTransferStatusSchema = z.enum([
  'PENDING',
  'ACCEPTED',
  'DECLINED',
  'CANCELLED',
  'EXPIRED',
]);

export type HostTransferStatus = z.infer<typeof hostTransferStatusSchema>;

export const pendingHostTransferSchema = z.object({
  transferId: z.string().min(1),
  roomId: z.string().min(1),
  fromHostGuestId: z.string().min(1),
  toGuestId: z.string().min(1),
  status: z.literal('PENDING'),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});

export type PendingHostTransfer = z.infer<typeof pendingHostTransferSchema>;

export const hostTransferResolutionSchema = z.object({
  transferId: z.string().min(1),
  roomId: z.string().min(1),
  fromHostGuestId: z.string().min(1),
  toGuestId: z.string().min(1),
  status: z.enum(['ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED']),
});

export type HostTransferResolution = z.infer<
  typeof hostTransferResolutionSchema
>;

export const lobbyChatMessageSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  senderGuestId: z.string().min(1),
  senderUsername: usernameSchema,
  senderAvatar: avatarSchema,
  text: z.string().trim().min(1).max(CHAT_MESSAGE_MAX_LENGTH),
  createdAt: z.iso.datetime(),
});

export type LobbyChatMessage = z.infer<typeof lobbyChatMessageSchema>;
