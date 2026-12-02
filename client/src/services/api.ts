import {
  apiErrorResponseSchema,
  createGuestRequestSchema,
  createRoomRequestSchema,
  guestResponseSchema,
  guestSessionResponseSchema,
  healthResponseSchema,
  roomResponseSchema,
  type ApiErrorCode,
  type CreateGuestRequest,
  type CreateRoomRequest,
  type GuestIdentity,
  type HealthResponse,
  type RoomState,
  type ValidationIssue,
} from '@draw-battle/shared';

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
  const response = await fetch('/api/guest', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(validatedInput),
  });

  if (!response.ok) {
    throw await parseErrorResponse(
      response,
      `Failed to create guest session (status ${response.status})`,
    );
  }

  const data: unknown = await response.json();
  return guestResponseSchema.parse(data).guest;
}

/**
 * Restores an active guest session from the HttpOnly cookie via GET /api/guest/session.
 */
export async function fetchGuestSession(): Promise<GuestIdentity | null> {
  const response = await fetch('/api/guest/session', {
    credentials: 'include',
  });

  if (!response.ok) {
    throw await parseErrorResponse(
      response,
      `Failed to restore guest session (status ${response.status})`,
    );
  }

  const data: unknown = await response.json();
  return guestSessionResponseSchema.parse(data).guest;
}

/**
 * Creates a private room as the authenticated guest via POST /api/rooms.
 */
export async function createRoom(
  input: CreateRoomRequest = {},
): Promise<RoomState> {
  const validatedInput = createRoomRequestSchema.parse(input);
  const response = await fetch('/api/rooms', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(validatedInput),
  });

  if (!response.ok) {
    throw await parseErrorResponse(
      response,
      `Failed to create room (status ${response.status})`,
    );
  }

  const data: unknown = await response.json();
  return roomResponseSchema.parse(data).room;
}
