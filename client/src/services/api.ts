import {
  acceptHostTransferResponseSchema,
  apiErrorResponseSchema,
  approveJoinRequestResponseSchema,
  chatHistoryResponseSchema,
  chatMessageResponseSchema,
  createGuestRequestSchema,
  createReportRequestSchema,
  createReportResponseSchema,
  createRoomRequestSchema,
  currentRoomResponseSchema,
  declineHostTransferResponseSchema,
  guestResponseSchema,
  guestSessionResponseSchema,
  healthResponseSchema,
  hostTransferParamsSchema,
  hostTransferResponseSchema,
  joinRequestParamsSchema,
  joinRequestResponseSchema,
  joinRoomRequestSchema,
  kickPlayerRequestSchema,
  kickPlayerResponseSchema,
  leaveRoomResponseSchema,
  manualRetryParamsSchema,
  manualRetryResponseSchema,
  matchRecoveryResponseSchema,
  matchResultParamsSchema,
  matchResultPayloadSchema,
  rejectJoinRequestResponseSchema,
  requestHostTransferBodySchema,
  revealedDrawingArtifactParamsSchema,
  revealedDrawingArtifactResponseSchema,
  roomIdParamsSchema,
  roomResponseSchema,
  roundResultParamsSchema,
  roundResultPayloadSchema,
  roundRevealParamsSchema,
  roundRevealPayloadSchema,
  sendChatMessageRequestSchema,
  setPlayerReadyRequestSchema,
  setRoomJoinOpenRequestSchema,
  updateGuestProfileRequestSchema,
  updateGuestProfileResponseSchema,
  updateRoomSettingsRequestSchema,
  type AcceptHostTransferResponse,
  type ApiErrorCode,
  type ApproveJoinRequestResponse,
  type UpdateGuestProfileRequest,
  type UpdateGuestProfileResponse,
  type ChatMessageResponse,
  type CreateGuestRequest,
  type CreateReportResponse,
  type CreateRoomRequest,
  type DeclineHostTransferResponse,
  type GuestIdentity,
  type HealthResponse,
  type KickPlayerResponse,
  type LeaveRoomResponse,
  type LobbyChatMessage,
  type ManualRetryResponse,
  type MatchRecoveryResponse,
  type MatchResultPayload,
  type PendingHostTransfer,
  type PendingJoinRequest,
  type RejectJoinRequestResponse,
  type ReportReason,
  type RevealedDrawingArtifactResponse,
  type RoomSettings,
  type RoomState,
  type RoundResultPayload,
  type RoundRevealPayload,
  type ValidationIssue,
} from '@draw-battle/shared';
import { z } from 'zod';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: ApiErrorCode;
  readonly details?: ValidationIssue[];

  constructor(
    message: string,
    status: number,
    code?: ApiErrorCode,
    details?: ValidationIssue[],
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function parseErrorResponse(
  response: Response,
  fallbackMessage: string,
): Promise<ApiClientError> {
  try {
    const body: unknown = await response.json();
    const parsed = apiErrorResponseSchema.safeParse(body);
    if (parsed.success) {
      return new ApiClientError(
        parsed.data.error.message,
        response.status,
        parsed.data.error.code,
        parsed.data.error.details,
      );
    }
  } catch {
    // Non-JSON error body; fall back to status-based error message.
  }

  return new ApiClientError(fallbackMessage, response.status);
}

interface RequestJsonOptions<TResponse> {
  method?: 'GET' | 'POST' | 'PATCH';
  body?: unknown;
  schema: z.ZodType<TResponse>;
  fallbackError: (status: number) => string;
}

async function requestJson<TResponse>(
  path: string,
  options: RequestJsonOptions<TResponse>,
): Promise<TResponse> {
  const init: RequestInit = {
    credentials: 'include',
  };
  if (options.method && options.method !== 'GET') {
    init.method = options.method;
  }
  if (options.body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(options.body);
  }

  const response = await fetch(path, init);

  if (!response.ok) {
    throw await parseErrorResponse(
      response,
      options.fallbackError(response.status),
    );
  }

  const data: unknown = await response.json();
  return options.schema.parse(data);
}

/**
 * Fetches backend health status via the relative /health endpoint
 * and validates the response against the shared Zod schema.
 */
export async function fetchHealth(): Promise<HealthResponse> {
  const response = await fetch('/health');

  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`);
  }

  const data: unknown = await response.json();
  return healthResponseSchema.parse(data);
}

/**
 * Creates a guest session (or returns the existing session) via POST /api/guest.
 */
export async function createGuestSession(
  input: CreateGuestRequest,
): Promise<GuestIdentity> {
  const validatedInput = createGuestRequestSchema.parse(input);
  const data = await requestJson('/api/guest', {
    method: 'POST',
    body: validatedInput,
    schema: guestResponseSchema,
    fallbackError: (status) =>
      `Failed to create guest session (status ${status})`,
  });
  return data.guest;
}

/**
 * Restores an active guest session from the HttpOnly cookie via GET /api/guest/session.
 */
export async function fetchGuestSession(): Promise<GuestIdentity | null> {
  const data = await requestJson('/api/guest/session', {
    schema: guestSessionResponseSchema,
    fallbackError: (status) =>
      `Failed to restore guest session (status ${status})`,
  });
  return data.guest;
}

/**
 * Updates the authenticated guest's username and preset avatar via PATCH /api/guest/profile.
 */
export async function updateGuestProfile(
  input: UpdateGuestProfileRequest,
): Promise<UpdateGuestProfileResponse> {
  const validatedInput = updateGuestProfileRequestSchema.parse(input);
  return requestJson('/api/guest/profile', {
    method: 'PATCH',
    body: validatedInput,
    schema: updateGuestProfileResponseSchema,
    fallbackError: (status) =>
      `Failed to update guest profile (status ${status})`,
  });
}

/**
 * Fetches the authenticated guest's active room, or null if not in a room.
 */
export async function fetchCurrentRoom(): Promise<RoomState | null> {
  const data = await requestJson('/api/rooms/current', {
    schema: currentRoomResponseSchema,
    fallbackError: (status) =>
      `Failed to fetch current room (status ${status})`,
  });
  return data.room;
}

/**
 * Creates a private room as the authenticated guest via POST /api/rooms.
 */
export async function createRoom(
  input: CreateRoomRequest = {},
): Promise<RoomState> {
  const validatedInput = createRoomRequestSchema.parse(input);
  const data = await requestJson('/api/rooms', {
    method: 'POST',
    body: validatedInput,
    schema: roomResponseSchema,
    fallbackError: (status) => `Failed to create room (status ${status})`,
  });
  return data.room;
}

/**
 * Submits a join request for a room code via POST /api/rooms/join.
 */
export async function requestJoinRoom(
  code: string,
): Promise<PendingJoinRequest> {
  const validatedInput = joinRoomRequestSchema.parse({ code });
  const data = await requestJson('/api/rooms/join', {
    method: 'POST',
    body: validatedInput,
    schema: joinRequestResponseSchema,
    fallbackError: (status) => `Failed to request room join (status ${status})`,
  });
  return data.joinRequest;
}

/**
 * Approves a pending join request as the room host.
 */
export async function approveJoinRequest(
  roomId: string,
  requestId: string,
): Promise<ApproveJoinRequestResponse> {
  const params = joinRequestParamsSchema.parse({ roomId, requestId });
  return requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/join-requests/${encodeURIComponent(params.requestId)}/approve`,
    {
      method: 'POST',
      schema: approveJoinRequestResponseSchema,
      fallbackError: (status) =>
        `Failed to approve join request (status ${status})`,
    },
  );
}

/**
 * Rejects a pending join request as the room host.
 */
export async function rejectJoinRequest(
  roomId: string,
  requestId: string,
): Promise<RejectJoinRequestResponse> {
  const params = joinRequestParamsSchema.parse({ roomId, requestId });
  return requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/join-requests/${encodeURIComponent(params.requestId)}/reject`,
    {
      method: 'POST',
      schema: rejectJoinRequestResponseSchema,
      fallbackError: (status) =>
        `Failed to reject join request (status ${status})`,
    },
  );
}

/**
 * Leaves a room as the authenticated member.
 */
export async function leaveRoom(roomId: string): Promise<LeaveRoomResponse> {
  const params = roomIdParamsSchema.parse({ roomId });
  return requestJson(`/api/rooms/${encodeURIComponent(params.roomId)}/leave`, {
    method: 'POST',
    schema: leaveRoomResponseSchema,
    fallbackError: (status) => `Failed to leave room (status ${status})`,
  });
}

/**
 * Kicks another active player from the lobby as the room host.
 */
export async function kickPlayer(
  roomId: string,
  guestId: string,
): Promise<KickPlayerResponse> {
  const params = roomIdParamsSchema.parse({ roomId });
  const validatedBody = kickPlayerRequestSchema.parse({ guestId });
  return requestJson(`/api/rooms/${encodeURIComponent(params.roomId)}/kick`, {
    method: 'POST',
    body: validatedBody,
    schema: kickPlayerResponseSchema,
    fallbackError: (status) => `Failed to kick player (status ${status})`,
  });
}

/**
 * Regenerates the room code as the room host.
 */
export async function regenerateRoomCode(roomId: string): Promise<RoomState> {
  const params = roomIdParamsSchema.parse({ roomId });
  const data = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/regenerate-code`,
    {
      method: 'POST',
      schema: roomResponseSchema,
      fallbackError: (status) =>
        `Failed to regenerate room code (status ${status})`,
    },
  );
  return data.room;
}

/**
 * Toggles whether new players can request to join the lobby as the room host.
 */
export async function setRoomJoinOpen(
  roomId: string,
  joinOpen: boolean,
): Promise<RoomState> {
  const params = roomIdParamsSchema.parse({ roomId });
  const validatedBody = setRoomJoinOpenRequestSchema.parse({ joinOpen });
  const data = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/join-open`,
    {
      method: 'POST',
      body: validatedBody,
      schema: roomResponseSchema,
      fallbackError: (status) =>
        `Failed to update room access (status ${status})`,
    },
  );
  return data.room;
}

/**
 * Updates lobby room settings as the room host via PATCH /api/rooms/:roomId/settings.
 */
export async function updateRoomSettings(
  roomId: string,
  settings: RoomSettings,
): Promise<RoomState> {
  const params = roomIdParamsSchema.parse({ roomId });
  const validatedBody = updateRoomSettingsRequestSchema.parse({ settings });
  const data = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/settings`,
    {
      method: 'PATCH',
      body: validatedBody,
      schema: roomResponseSchema,
      fallbackError: (status) =>
        `Failed to update room settings (status ${status})`,
    },
  );
  return data.room;
}

/**
 * Initiates a confirmed manual host transfer as the current host.
 */
export async function requestHostTransfer(
  roomId: string,
  targetGuestId: string,
): Promise<PendingHostTransfer> {
  const params = roomIdParamsSchema.parse({ roomId });
  const validatedBody = requestHostTransferBodySchema.parse({ targetGuestId });
  const data = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/host-transfer`,
    {
      method: 'POST',
      body: validatedBody,
      schema: hostTransferResponseSchema,
      fallbackError: (status) =>
        `Failed to request host transfer (status ${status})`,
    },
  );
  return data.hostTransfer;
}

/**
 * Accepts a pending manual host transfer as the invited player.
 */
export async function acceptHostTransfer(
  roomId: string,
  transferId: string,
): Promise<AcceptHostTransferResponse> {
  const params = hostTransferParamsSchema.parse({ roomId, transferId });
  return requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/host-transfer/${encodeURIComponent(params.transferId)}/accept`,
    {
      method: 'POST',
      schema: acceptHostTransferResponseSchema,
      fallbackError: (status) =>
        `Failed to accept host transfer (status ${status})`,
    },
  );
}

/**
 * Declines a pending manual host transfer as the invited player.
 */
export async function declineHostTransfer(
  roomId: string,
  transferId: string,
): Promise<DeclineHostTransferResponse> {
  const params = hostTransferParamsSchema.parse({ roomId, transferId });
  return requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/host-transfer/${encodeURIComponent(params.transferId)}/decline`,
    {
      method: 'POST',
      schema: declineHostTransferResponseSchema,
      fallbackError: (status) =>
        `Failed to decline host transfer (status ${status})`,
    },
  );
}

/**
 * Sets the authenticated player's readiness in the lobby.
 */
export async function setPlayerReady(
  roomId: string,
  isReady: boolean,
): Promise<RoomState> {
  const params = roomIdParamsSchema.parse({ roomId });
  const validatedBody = setPlayerReadyRequestSchema.parse({ isReady });
  const data = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/ready`,
    {
      method: 'POST',
      body: validatedBody,
      schema: roomResponseSchema,
      fallbackError: (status) =>
        `Failed to update readiness (status ${status})`,
    },
  );
  return data.room;
}

/**
 * Fetches ephemeral lobby chat history for the active room session.
 */
export async function fetchLobbyChat(
  roomId: string,
): Promise<LobbyChatMessage[]> {
  const params = roomIdParamsSchema.parse({ roomId });
  const data = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/chat`,
    {
      schema: chatHistoryResponseSchema,
      fallbackError: (status) =>
        `Failed to fetch lobby chat (status ${status})`,
    },
  );
  return data.messages;
}

/**
 * Sends a lobby chat message as an active room member.
 */
export async function sendLobbyChat(
  roomId: string,
  text: string,
): Promise<ChatMessageResponse> {
  const params = roomIdParamsSchema.parse({ roomId });
  const validatedBody = sendChatMessageRequestSchema.parse({ text });
  return requestJson(`/api/rooms/${encodeURIComponent(params.roomId)}/chat`, {
    method: 'POST',
    body: validatedBody,
    schema: chatMessageResponseSchema,
    fallbackError: (status) => `Failed to send chat message (status ${status})`,
  });
}

/**
 * Submits a private report for a lobby chat message.
 */
export async function submitChatReport(
  roomId: string,
  messageId: string,
  reason: ReportReason,
): Promise<CreateReportResponse> {
  const params = roomIdParamsSchema.parse({ roomId });
  const validatedBody = createReportRequestSchema.parse({ messageId, reason });
  return requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/reports`,
    {
      method: 'POST',
      body: validatedBody,
      schema: createReportResponseSchema,
      fallbackError: (status) => `Failed to submit report (status ${status})`,
    },
  );
}

const revealedRoundHttpResponseSchema = z.object({
  reveal: roundRevealPayloadSchema.nullable(),
});

/**
 * Retrieves already-revealed round state for an authorized room participant on reconnect.
 */
export async function fetchRevealedRound(
  roomId: string,
  roundId: string,
): Promise<RoundRevealPayload | null> {
  const params = roundRevealParamsSchema.parse({ roomId, roundId });
  const result = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/rounds/${encodeURIComponent(params.roundId)}/reveal`,
    {
      schema: revealedRoundHttpResponseSchema,
      fallbackError: (status) =>
        `Failed to fetch round reveal state (status ${status})`,
    },
  );
  return result.reveal;
}

/**
 * Retrieves an authorized private drawing artifact after round reveal.
 */
export async function fetchRevealedArtifact(
  roomId: string,
  roundId: string,
  submissionId: string,
): Promise<RevealedDrawingArtifactResponse> {
  const params = revealedDrawingArtifactParamsSchema.parse({
    roomId,
    roundId,
    submissionId,
  });
  return requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/rounds/${encodeURIComponent(params.roundId)}/submissions/${encodeURIComponent(params.submissionId)}/artifact`,
    {
      schema: revealedDrawingArtifactResponseSchema,
      fallbackError: (status) =>
        `Failed to fetch revealed drawing artifact (status ${status})`,
    },
  );
}

const roundResultHttpResponseSchema = z.object({
  result: roundResultPayloadSchema.nullable(),
});

/**
 * Retrieves persisted round result for an authorized room participant on reconnect.
 */
export async function fetchRoundResult(
  roomId: string,
  roundId: string,
): Promise<RoundResultPayload | null> {
  const params = roundResultParamsSchema.parse({ roomId, roundId });
  const response = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/rounds/${encodeURIComponent(params.roundId)}/result`,
    {
      schema: roundResultHttpResponseSchema,
      fallbackError: (status) =>
        `Failed to fetch round result (status ${status})`,
    },
  );
  return response.result;
}

const matchResultHttpResponseSchema = z.object({
  result: matchResultPayloadSchema.nullable(),
});

/**
 * Retrieves persisted match completion result for an authorized participant on reconnect.
 */
export async function fetchMatchResult(
  roomId: string,
  matchId: string,
): Promise<MatchResultPayload | null> {
  const params = matchResultParamsSchema.parse({ roomId, matchId });
  const response = await requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/matches/${encodeURIComponent(params.matchId)}/result`,
    {
      schema: matchResultHttpResponseSchema,
      fallbackError: (status) =>
        `Failed to fetch match result (status ${status})`,
    },
  );
  return response.result;
}

/**
 * Retrieves the full authoritative match recovery snapshot on browser refresh or reconnect.
 */
export async function fetchMatchRecovery(
  roomId: string,
): Promise<MatchRecoveryResponse> {
  const params = roomIdParamsSchema.parse({ roomId });
  return requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/recovery`,
    {
      schema: matchRecoveryResponseSchema,
      fallbackError: (status) =>
        `Failed to recover match state (status ${status})`,
    },
  );
}

/**
 * Triggers a controlled manual retry for the caller's failed drawing evaluation.
 */
export async function retrySubmissionEvaluation(
  roomId: string,
  roundId: string,
  submissionId: string,
): Promise<ManualRetryResponse> {
  const params = manualRetryParamsSchema.parse({
    roomId,
    roundId,
    submissionId,
  });
  return requestJson(
    `/api/rooms/${encodeURIComponent(params.roomId)}/rounds/${encodeURIComponent(params.roundId)}/submissions/${encodeURIComponent(params.submissionId)}/retry`,
    {
      method: 'POST',
      schema: manualRetryResponseSchema,
      fallbackError: (status) =>
        `Failed to retry drawing evaluation (status ${status})`,
    },
  );
}
