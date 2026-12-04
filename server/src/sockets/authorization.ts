import type { ApiErrorResponse, GuestIdentity } from '@draw-battle/shared';
import { ZodError, type z } from 'zod';
import { AppError } from '../middleware/errorHandler.js';
import {
  authorizeRoomMember,
  type AuthorizedRoomContext,
  type RoomAuthorizationOptions,
  type RoomAuthorizationPrismaClient,
} from '../modules/rooms/room.authorization.js';
import type { TypedSocket } from './middleware.js';

export interface AuthorizeSocketRoomCommandOptions extends RoomAuthorizationOptions {
  prisma?: RoomAuthorizationPrismaClient;
}

/**
 * Returns the server-verified guest identity attached to socket.data.guest,
 * throwing 401 UNAUTHORIZED if the socket is not authenticated.
 */
export function getAuthenticatedSocketGuest(
  socket: TypedSocket,
): GuestIdentity {
  const guest = socket.data?.guest;
  if (!guest || typeof guest.guestId !== 'string' || !guest.guestId) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  return guest;
}

/**
 * Converts validation, authorization, and unexpected errors into a safe
 * acknowledgement payload without leaking session tokens or database details.
 */
export function toSocketErrorResponse(
  error: unknown,
  fallbackMessage = 'Request could not be completed.',
): { ok: false } & ApiErrorResponse {
  if (error instanceof AppError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
      },
    };
  }

  if (error instanceof ZodError) {
    return {
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: error.issues[0]?.message ?? 'Invalid request payload.',
      },
    };
  }

  return {
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: fallbackMessage,
    },
  };
}

/**
 * Enforces socket authentication, Zod payload validation, and fresh per-command
 * room authorization before any room-scoped handler executes business logic.
 */
export async function authorizeSocketRoomCommand<
  TSchema extends z.ZodType<{ roomId: string }>,
>(
  socket: TypedSocket,
  schema: TSchema,
  payload: unknown,
  options: AuthorizeSocketRoomCommandOptions = {},
): Promise<{
  guest: GuestIdentity;
  data: z.infer<TSchema>;
  auth: AuthorizedRoomContext;
}> {
  const guest = getAuthenticatedSocketGuest(socket);
  const data = schema.parse(payload);
  const auth = await authorizeRoomMember(options.prisma, guest, data.roomId, {
    requireHost: options.requireHost,
    allowedStatuses: options.allowedStatuses,
  });

  return { guest, data, auth };
}
