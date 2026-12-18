import { z } from 'zod';
import { CHAT_MESSAGE_MAX_LENGTH, REPORT_REASONS } from '../constants/index.js';
import { avatarSchema, guestIdentitySchema, usernameSchema } from './guest.js';
import {
  hostTransferResolutionSchema,
  joinRequestResolutionSchema,
  lobbyChatMessageSchema,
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

export const updateGuestProfileRequestSchema = z.object({
  username: usernameSchema,
  avatar: avatarSchema,
});

export type UpdateGuestProfileRequest = z.infer<
  typeof updateGuestProfileRequestSchema
>;

export const updateGuestProfileResponseSchema = z.object({
  guest: guestIdentitySchema,
  room: roomStateSchema.nullable(),
});

export type UpdateGuestProfileResponse = z.infer<
  typeof updateGuestProfileResponseSchema
>;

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

export const currentRoomResponseSchema = z.object({
  room: roomStateSchema.nullable(),
});

export type CurrentRoomResponse = z.infer<typeof currentRoomResponseSchema>;

export const updateRoomSettingsRequestSchema = z.object({
  settings: roomSettingsSchema,
});

export type UpdateRoomSettingsRequest = z.infer<
  typeof updateRoomSettingsRequestSchema
>;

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

export const setPlayerReadyRequestSchema = z.object({
  isReady: z.boolean(),
});

export type SetPlayerReadyRequest = z.infer<typeof setPlayerReadyRequestSchema>;

export const sendChatMessageRequestSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty.')
    .max(
      CHAT_MESSAGE_MAX_LENGTH,
      `Message must be at most ${CHAT_MESSAGE_MAX_LENGTH} characters.`,
    ),
});

export type SendChatMessageRequest = z.infer<
  typeof sendChatMessageRequestSchema
>;

export const chatMessageResponseSchema = z.object({
  message: lobbyChatMessageSchema,
});

export type ChatMessageResponse = z.infer<typeof chatMessageResponseSchema>;

export const chatHistoryResponseSchema = z.object({
  messages: z.array(lobbyChatMessageSchema),
});

export type ChatHistoryResponse = z.infer<typeof chatHistoryResponseSchema>;

export const reportReasonSchema = z.enum(REPORT_REASONS);

export type ReportReason = z.infer<typeof reportReasonSchema>;

export const createReportRequestSchema = z.object({
  messageId: z.string().min(1),
  reason: reportReasonSchema,
});

export type CreateReportRequest = z.infer<typeof createReportRequestSchema>;

export const reportSummarySchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  messageId: z.string().min(1),
  reason: reportReasonSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});

export type ReportSummary = z.infer<typeof reportSummarySchema>;

export const createReportResponseSchema = z.object({
  report: reportSummarySchema,
});

export type CreateReportResponse = z.infer<typeof createReportResponseSchema>;
