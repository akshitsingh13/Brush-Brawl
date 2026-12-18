import { z } from 'zod';
import {
  CHAT_MESSAGE_MAX_LENGTH,
  MAX_DRAWING_BATCH_SIZE,
  MAX_DRAWING_OPERATIONS_REPLAY,
  MAX_PLAYERS_PER_ROOM,
  MAX_ROUND_SCORE,
  PRESET_MESSAGE_IDS,
  PRESET_REACTIONS,
  REMATCH_STATUSES,
  RESULTS_RETURN_STATUSES,
  SOCKET_EVENTS,
} from '../constants/index.js';
import {
  drawingCommandOperationSchema,
  drawingOperationSchema,
  drawingOperationsArraySchema,
  drawingSnapshotSchema,
  storedCommandEntrySchema,
} from './drawing.js';
import type { ApiErrorResponse } from './error.js';
import { usernameSchema } from './guest.js';
import {
  hostTransferResolutionSchema,
  joinRequestResolutionSchema,
  lobbyChatMessageSchema,
  matchStatusSchema,
  pendingHostTransferSchema,
  pendingJoinRequestSchema,
  playerStateSchema,
  roomCodeSchema,
  roomSettingsSchema,
  roomStateSchema,
} from './room.js';

const nonEmptyIdSchema = z.string().trim().min(1);

export const roomCreatePayloadSchema = z.object({
  settings: roomSettingsSchema.optional(),
});

export type RoomCreatePayload = z.infer<typeof roomCreatePayloadSchema>;

export const roomJoinPayloadSchema = z.object({
  code: roomCodeSchema,
});

export type RoomJoinPayload = z.infer<typeof roomJoinPayloadSchema>;

export const playerReadyPayloadSchema = z.object({
  roomId: nonEmptyIdSchema.optional(),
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

// --- Game lifecycle contracts ---

export const gameStartPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
});

export type GameStartPayload = z.infer<typeof gameStartPayloadSchema>;

export const gameCountdownPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  matchId: nonEmptyIdSchema,
  secondsRemaining: z.number().int().min(0).max(5),
  endsAt: z.iso.datetime(),
  cancelled: z.boolean(),
  nextRoundNumber: z.number().int().min(1).optional(),
  totalRegularRounds: z.number().int().min(1).optional(),
  isSuddenDeath: z.boolean().optional(),
});

export type GameCountdownPayload = z.infer<typeof gameCountdownPayloadSchema>;

export const gameStartedPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  matchId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  roundNumber: z.number().int().min(1),
  totalRegularRounds: z.number().int().min(1),
  isSuddenDeath: z.boolean(),
  targetWord: z.string().trim().min(1),
  startedAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
});

export type GameStartedPayload = z.infer<typeof gameStartedPayloadSchema>;

export const roundEndedReasonSchema = z.enum([
  'both_submitted',
  'timer_expired',
  'forfeit',
  'interrupted',
]);

export type RoundEndedReason = z.infer<typeof roundEndedReasonSchema>;

export const roundEndedPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  matchId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  roundNumber: z.number().int().min(1),
  reason: roundEndedReasonSchema,
  endedAt: z.iso.datetime(),
});

export type RoundEndedPayload = z.infer<typeof roundEndedPayloadSchema>;

// --- Drawing synchronization contracts ---

export const drawingOperationPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  clientOperationId: nonEmptyIdSchema,
  operation: drawingOperationSchema,
});

export type DrawingOperationPayload = z.infer<
  typeof drawingOperationPayloadSchema
>;

export const drawingOperationAckSchema = z.object({
  sequence: z.number().int().nonnegative(),
  clientOperationId: nonEmptyIdSchema,
});

export type DrawingOperationAck = z.infer<typeof drawingOperationAckSchema>;

export const drawingOperationEventPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  guestId: nonEmptyIdSchema,
  clientOperationId: nonEmptyIdSchema.optional(),
  operation: drawingOperationSchema,
});

export type DrawingOperationEventPayload = z.infer<
  typeof drawingOperationEventPayloadSchema
>;

export const drawingBatchItemSchema = z.object({
  clientOperationId: nonEmptyIdSchema,
  operation: drawingCommandOperationSchema,
});

export type DrawingBatchItem = z.infer<typeof drawingBatchItemSchema>;

export const drawingBatchPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  operations: z
    .array(drawingBatchItemSchema)
    .min(1)
    .max(MAX_DRAWING_BATCH_SIZE),
});

export type DrawingBatchPayload = z.infer<typeof drawingBatchPayloadSchema>;

export const drawingBatchAckSchema = z.object({
  lastAcceptedSequence: z.number().int().min(-1),
  accepted: z.array(drawingOperationAckSchema).max(MAX_DRAWING_BATCH_SIZE),
});

export type DrawingBatchAck = z.infer<typeof drawingBatchAckSchema>;

export const drawingSyncPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  lastKnownSequence: z.number().int().min(-1),
});

export type DrawingSyncPayload = z.infer<typeof drawingSyncPayloadSchema>;

export const drawingSyncResponseSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('delta'),
    roomId: nonEmptyIdSchema,
    roundId: nonEmptyIdSchema,
    lastSequence: z.number().int().min(-1),
    operations: z
      .array(storedCommandEntrySchema)
      .max(MAX_DRAWING_OPERATIONS_REPLAY),
  }),
  z.object({
    mode: z.literal('snapshot'),
    roomId: nonEmptyIdSchema,
    roundId: nonEmptyIdSchema,
    snapshot: drawingSnapshotSchema,
    subsequentOperations: z
      .array(storedCommandEntrySchema)
      .max(MAX_DRAWING_OPERATIONS_REPLAY),
  }),
]);

export type DrawingSyncResponse = z.infer<typeof drawingSyncResponseSchema>;

export const drawingSnapshotPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  guestId: nonEmptyIdSchema,
  lastSequence: z.number().int().min(-1),
  operations: drawingOperationsArraySchema,
});

export type DrawingSnapshotPayload = z.infer<
  typeof drawingSnapshotPayloadSchema
>;

// --- Submission contracts ---

export const roundSubmitPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  isBlank: z.boolean().optional(),
  operations: drawingOperationsArraySchema.optional(),
});

export type RoundSubmitPayload = z.infer<typeof roundSubmitPayloadSchema>;

export const roundSubmittedPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  guestId: nonEmptyIdSchema,
  submittedAt: z.iso.datetime(),
  allSubmitted: z.boolean(),
});

export type RoundSubmittedPayload = z.infer<typeof roundSubmittedPayloadSchema>;

// --- Reveal contracts ---

export const revealedDrawingEntrySchema = z.object({
  guestId: nonEmptyIdSchema,
  submissionId: nonEmptyIdSchema,
  isBlank: z.boolean(),
  artifactRef: z.string().trim().min(1).nullable(),
  submittedAt: z.iso.datetime(),
});

export type RevealedDrawingEntry = z.infer<typeof revealedDrawingEntrySchema>;

export const roundRevealPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  matchId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  roundNumber: z.number().int().min(1),
  isSuddenDeath: z.boolean(),
  targetWord: z.string().trim().min(1),
  revealedAt: z.iso.datetime(),
  drawings: z.array(revealedDrawingEntrySchema).length(MAX_PLAYERS_PER_ROOM),
});

export type RoundRevealPayload = z.infer<typeof roundRevealPayloadSchema>;

export const roundRevealParamsSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
});

export const revealedDrawingArtifactParamsSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  submissionId: nonEmptyIdSchema,
});

export const revealedDrawingArtifactResponseSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  submissionId: nonEmptyIdSchema,
  guestId: nonEmptyIdSchema,
  isBlank: z.boolean(),
  operations: drawingOperationsArraySchema,
});

export type RevealedDrawingArtifactResponse = z.infer<
  typeof revealedDrawingArtifactResponseSchema
>;

// --- Results contracts ---

export const playerRoundScoreSchema = z.object({
  guestId: nonEmptyIdSchema,
  roundScore: z.number().int().min(0).max(MAX_ROUND_SCORE),
  cumulativeScore: z.number().int().min(0),
  isBlank: z.boolean(),
  imageUrl: z.string().trim().min(1).nullable().optional(),
});

export type PlayerRoundScore = z.infer<typeof playerRoundScoreSchema>;

export const roundResultPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  matchId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  roundNumber: z.number().int().min(1),
  isSuddenDeath: z.boolean(),
  targetWord: z.string().trim().min(1),
  results: z.array(playerRoundScoreSchema).min(1).max(MAX_PLAYERS_PER_ROOM),
  nextMatchStatus: matchStatusSchema,
  evaluatedAt: z.iso.datetime().optional(),
});

export type RoundResultPayload = z.infer<typeof roundResultPayloadSchema>;

export const roundResultParamsSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
});

export const evaluationFailureReasonSchema = z.enum([
  'TEMPORARY_UNAVAILABLE',
  'RATE_LIMITED',
  'QUOTA_EXHAUSTED',
  'TIMEOUT_OR_NETWORK',
  'INVALID_OUTPUT',
  'NON_RETRYABLE',
  'UNKNOWN',
]);

export type EvaluationFailureReason = z.infer<
  typeof evaluationFailureReasonSchema
>;

export const publicSubmissionEvaluationStateSchema = z.object({
  submissionId: nonEmptyIdSchema,
  guestId: nonEmptyIdSchema,
  status: z.enum(['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED']),
  manualRetryAvailable: z.boolean(),
  manualRetryUsed: z.boolean(),
  retryExhausted: z.boolean(),
  nextAutomaticRetryAt: z.iso.datetime().nullable(),
  failureReason: evaluationFailureReasonSchema.nullable(),
  message: z.string().nullable(),
});

export type PublicSubmissionEvaluationState = z.infer<
  typeof publicSubmissionEvaluationStateSchema
>;

export const roundEvaluationStatusPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  matchId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  overallStatus: z.enum([
    'PENDING',
    'PROCESSING',
    'SUCCEEDED',
    'PARTIAL_FAILURE',
    'FAILED',
  ]),
  providerAvailable: z.boolean(),
  providerRetryAfterAt: z.iso.datetime().nullable(),
  providerMessage: z.string().nullable(),
  submissions: z
    .array(publicSubmissionEvaluationStateSchema)
    .length(MAX_PLAYERS_PER_ROOM),
  updatedAt: z.iso.datetime(),
});

export type RoundEvaluationStatusPayload = z.infer<
  typeof roundEvaluationStatusPayloadSchema
>;

export const manualRetryParamsSchema = z.object({
  roomId: nonEmptyIdSchema,
  roundId: nonEmptyIdSchema,
  submissionId: nonEmptyIdSchema,
});

export type ManualRetryParams = z.infer<typeof manualRetryParamsSchema>;

export const manualRetryResponseSchema = z.object({
  evaluationStatus: roundEvaluationStatusPayloadSchema,
  roundResult: roundResultPayloadSchema.nullable(),
});

export type ManualRetryResponse = z.infer<typeof manualRetryResponseSchema>;

export const matchResultPlayerSchema = z.object({
  guestId: nonEmptyIdSchema,
  totalScore: z.number().int().min(0),
});

export type MatchResultPlayer = z.infer<typeof matchResultPlayerSchema>;

export const matchResultPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  matchId: nonEmptyIdSchema,
  status: z.enum(['MATCH_COMPLETED', 'INTERRUPTED']),
  winnerGuestId: nonEmptyIdSchema.nullable(),
  players: z.array(matchResultPlayerSchema).min(1).max(MAX_PLAYERS_PER_ROOM),
  regularRoundsCompleted: z.number().int().min(0).optional(),
  suddenDeathRoundsPlayed: z.number().int().min(0).optional(),
  completedAt: z.iso.datetime(),
});

export type MatchResultPayload = z.infer<typeof matchResultPayloadSchema>;

export const matchResultParamsSchema = z.object({
  roomId: nonEmptyIdSchema,
  matchId: nonEmptyIdSchema,
});

export const rematchActionSchema = z.enum(['request', 'accept', 'decline']);

export type RematchAction = z.infer<typeof rematchActionSchema>;

export const rematchStatusSchema = z.enum(REMATCH_STATUSES);

export type RematchStatus = z.infer<typeof rematchStatusSchema>;

export const rematchRequestPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  action: rematchActionSchema,
});

export type RematchRequestPayload = z.infer<typeof rematchRequestPayloadSchema>;

export const rematchUpdatedPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  status: rematchStatusSchema,
  requestedByGuestId: nonEmptyIdSchema.nullable(),
  acceptedGuestIds: z.array(nonEmptyIdSchema).max(MAX_PLAYERS_PER_ROOM),
  expiresAt: z.iso.datetime().nullable(),
});

export type RematchUpdatedPayload = z.infer<typeof rematchUpdatedPayloadSchema>;

export const resultsReturnStatusSchema = z.enum(RESULTS_RETURN_STATUSES);

export type ResultsReturnStatus = z.infer<typeof resultsReturnStatusSchema>;

export const resultsReturnRequestPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
});

export type ResultsReturnRequestPayload = z.infer<
  typeof resultsReturnRequestPayloadSchema
>;

export const resultsReturnUpdatedPayloadSchema = z.object({
  roomId: nonEmptyIdSchema,
  status: resultsReturnStatusSchema,
  returnedGuestIds: z.array(nonEmptyIdSchema).max(MAX_PLAYERS_PER_ROOM),
  expiresAt: z.iso.datetime().nullable(),
});

export type ResultsReturnUpdatedPayload = z.infer<
  typeof resultsReturnUpdatedPayloadSchema
>;

export const matchRecoveryResponseSchema = z.object({
  room: roomStateSchema,
  match: z
    .object({
      matchId: nonEmptyIdSchema,
      status: matchStatusSchema,
      currentRoundNumber: z.number().int().min(0),
      totalRegularRounds: z.number().int().min(1),
      playerOneGuestId: nonEmptyIdSchema,
      playerTwoGuestId: nonEmptyIdSchema,
      playerOneScore: z.number().int().min(0),
      playerTwoScore: z.number().int().min(0),
      winnerGuestId: nonEmptyIdSchema.nullable(),
      completedAt: z.iso.datetime().nullable(),
    })
    .nullable(),
  countdown: gameCountdownPayloadSchema.nullable(),
  activeRound: z
    .object({
      roundId: nonEmptyIdSchema,
      roundNumber: z.number().int().min(1),
      isSuddenDeath: z.boolean(),
      targetWord: z.string().trim().min(1),
      startedAt: z.iso.datetime(),
      endsAt: z.iso.datetime(),
      hasSubmitted: z.boolean(),
    })
    .nullable(),
  reveal: roundRevealPayloadSchema.nullable(),
  evaluationStatus: roundEvaluationStatusPayloadSchema.nullable().optional(),
  roundResult: roundResultPayloadSchema.nullable(),
  matchResult: matchResultPayloadSchema.nullable(),
  rematch: rematchUpdatedPayloadSchema.nullable().optional(),
  resultsReturn: resultsReturnUpdatedPayloadSchema.nullable().optional(),
});

export type MatchRecoveryResponse = z.infer<typeof matchRecoveryResponseSchema>;

// --- In-round preset message contracts ---

export const presetMessageIdSchema = z.enum(PRESET_MESSAGE_IDS);

export const presetSendPayloadSchema = z
  .object({
    roomId: nonEmptyIdSchema,
    presetId: presetMessageIdSchema,
  })
  .strict();

export type PresetSendPayload = z.infer<typeof presetSendPayloadSchema>;

export const presetMessagePayloadSchema = z.object({
  id: nonEmptyIdSchema,
  roomId: nonEmptyIdSchema,
  senderGuestId: nonEmptyIdSchema,
  senderUsername: usernameSchema,
  presetId: presetMessageIdSchema,
  text: z.string().trim().min(1),
  sentAt: z.iso.datetime(),
});

export type PresetMessagePayload = z.infer<typeof presetMessagePayloadSchema>;

// --- Reaction contracts ---

export const reactionEmojiSchema = z.enum(PRESET_REACTIONS);

export type ReactionEmoji = z.infer<typeof reactionEmojiSchema>;

export const reactionSendPayloadSchema = z
  .object({
    roomId: nonEmptyIdSchema,
    emoji: reactionEmojiSchema,
  })
  .strict();

export type ReactionSendPayload = z.infer<typeof reactionSendPayloadSchema>;

export const reactionReceivedPayloadSchema = z.object({
  id: nonEmptyIdSchema.optional(),
  roomId: nonEmptyIdSchema,
  fromGuestId: nonEmptyIdSchema,
  emoji: reactionEmojiSchema,
  sentAt: z.iso.datetime(),
});

export type ReactionReceivedPayload = z.infer<
  typeof reactionReceivedPayloadSchema
>;

// --- Rematch contracts ---

export const sessionReplacedPayloadSchema = z.object({
  reason: z.literal('duplicate_tab'),
});

export type SessionReplacedPayload = z.infer<
  typeof sessionReplacedPayloadSchema
>;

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
  [SOCKET_EVENTS.GAME_START]: (
    payload: GameStartPayload,
    ack?: (response: SocketAck) => void,
  ) => void;
  [SOCKET_EVENTS.DRAWING_OPERATION]: (
    payload: DrawingOperationPayload,
    ack?: (response: SocketAck<DrawingOperationAck>) => void,
  ) => void;
  [SOCKET_EVENTS.DRAWING_BATCH]: (
    payload: DrawingBatchPayload,
    ack?: (response: SocketAck<DrawingBatchAck>) => void,
  ) => void;
  [SOCKET_EVENTS.DRAWING_SYNC]: (
    payload: DrawingSyncPayload,
    ack?: (response: SocketAck<DrawingSyncResponse>) => void,
  ) => void;
  [SOCKET_EVENTS.ROUND_SUBMIT]: (
    payload: RoundSubmitPayload,
    ack?: (response: SocketAck<RoundSubmittedPayload>) => void,
  ) => void;
  [SOCKET_EVENTS.CHAT_SEND]: (
    payload: ChatSendPayload,
    ack?: (response: SocketAck<ChatMessagePayload>) => void,
  ) => void;
  [SOCKET_EVENTS.PRESET_SEND]: (
    payload: PresetSendPayload,
    ack?: (response: SocketAck<PresetMessagePayload>) => void,
  ) => void;
  [SOCKET_EVENTS.REACTION_SEND]: (
    payload: ReactionSendPayload,
    ack?: (response: SocketAck<ReactionReceivedPayload>) => void,
  ) => void;
  [SOCKET_EVENTS.REMATCH_REQUEST]: (
    payload: RematchRequestPayload,
    ack?: (response: SocketAck<RematchUpdatedPayload>) => void,
  ) => void;
  [SOCKET_EVENTS.RESULTS_RETURN_LOBBY]: (
    payload: ResultsReturnRequestPayload,
    ack?: (response: SocketAck<ResultsReturnUpdatedPayload>) => void,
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
  [SOCKET_EVENTS.GAME_COUNTDOWN]: (payload: GameCountdownPayload) => void;
  [SOCKET_EVENTS.GAME_STARTED]: (payload: GameStartedPayload) => void;
  [SOCKET_EVENTS.ROUND_ENDED]: (payload: RoundEndedPayload) => void;
  [SOCKET_EVENTS.DRAWING_OPERATION]: (
    payload: DrawingOperationEventPayload,
  ) => void;
  [SOCKET_EVENTS.DRAWING_SNAPSHOT]: (payload: DrawingSnapshotPayload) => void;
  [SOCKET_EVENTS.ROUND_SUBMITTED]: (payload: RoundSubmittedPayload) => void;
  [SOCKET_EVENTS.ROUND_REVEAL]: (payload: RoundRevealPayload) => void;
  [SOCKET_EVENTS.EVALUATION_STATUS]: (
    payload: RoundEvaluationStatusPayload,
  ) => void;
  [SOCKET_EVENTS.ROUND_RESULT]: (payload: RoundResultPayload) => void;
  [SOCKET_EVENTS.MATCH_RESULT]: (payload: MatchResultPayload) => void;
  [SOCKET_EVENTS.CHAT_MESSAGE]: (payload: ChatMessagePayload) => void;
  [SOCKET_EVENTS.PRESET_MESSAGE]: (payload: PresetMessagePayload) => void;
  [SOCKET_EVENTS.REACTION_RECEIVED]: (payload: ReactionReceivedPayload) => void;
  [SOCKET_EVENTS.REMATCH_UPDATED]: (payload: RematchUpdatedPayload) => void;
  [SOCKET_EVENTS.RESULTS_RETURN_UPDATED]: (
    payload: ResultsReturnUpdatedPayload,
  ) => void;
  [SOCKET_EVENTS.SESSION_REPLACED]: (payload: SessionReplacedPayload) => void;
  [SOCKET_EVENTS.ERROR]: (payload: ApiErrorResponse) => void;
}
