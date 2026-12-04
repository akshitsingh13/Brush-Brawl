import {
  drawingOperationAckSchema,
  drawingOperationPayloadSchema,
  IN_ROUND_ALLOWED_STATUSES,
  MAX_DRAWING_OPERATIONS_REPLAY,
  type DrawingOperation,
  type DrawingOperationAck,
  type GuestIdentity,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  authorizeRoomMember,
  type RoomAuthorizationPrismaClient,
} from '../rooms/room.authorization.js';

export type RoundAuthorizationPrismaClient = RoomAuthorizationPrismaClient &
  Pick<PrismaClient, 'round'>;

export interface AuthorizedDrawingRound {
  roomId: string;
  roundId: string;
  matchId: string;
}

export interface RoundAuthorizationContext {
  authorizeDrawingRound(
    guest: GuestIdentity,
    roomId: string,
    roundId: string,
    now?: Date,
  ): Promise<AuthorizedDrawingRound>;
}

/**
 * Production fail-closed round authorization backed by PostgreSQL Room, Match,
 * Round, and DrawingSubmission records. Never trusts client-supplied state.
 */
export function createPrismaRoundAuthorizationContext(
  prismaInput?: Partial<RoundAuthorizationPrismaClient>,
): RoundAuthorizationContext {
  return {
    async authorizeDrawingRound(
      guest: GuestIdentity,
      roomId: string,
      roundId: string,
      now: Date = new Date(),
    ): Promise<AuthorizedDrawingRound> {
      const fallbackPrisma =
        prismaInput?.room && prismaInput?.round
          ? (prismaInput as RoundAuthorizationPrismaClient)
          : undefined;
      const prisma = fallbackPrisma ?? getPrismaClient();

      await authorizeRoomMember(prisma, guest, roomId, {
        allowedStatuses: IN_ROUND_ALLOWED_STATUSES,
      });

      const round = await prisma.round.findUnique({
        where: { id: roundId },
        include: {
          match: true,
          submissions: {
            where: { guestId: guest.guestId },
          },
        },
      });

      if (!round || round.match.roomId !== roomId) {
        throw new AppError(404, 'NOT_FOUND', 'Active round not found.');
      }

      const isParticipant =
        round.match.playerOneGuestId === guest.guestId ||
        round.match.playerTwoGuestId === guest.guestId;
      if (!isParticipant) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You are not a participant in this match.',
        );
      }

      if (
        round.status !== 'ACTIVE' ||
        round.endedAt !== null ||
        (round.endsAt !== null && now.getTime() >= round.endsAt.getTime())
      ) {
        throw new AppError(
          409,
          'CONFLICT',
          'This round is no longer accepting drawing operations.',
        );
      }

      if (round.submissions.length > 0) {
        throw new AppError(
          409,
          'CONFLICT',
          'Your drawing has already been submitted for this round.',
        );
      }

      return {
        roomId,
        roundId: round.id,
        matchId: round.matchId,
      };
    },
  };
}

interface StoredOperationMeta {
  sequence: number;
  canonicalPayload: string;
}

interface PrivateDrawingStream {
  roomId: string;
  roundId: string;
  guestId: string;
  operations: DrawingOperation[];
  byClientOpId: Map<string, StoredOperationMeta>;
  locked: boolean;
}

function streamKey(roomId: string, roundId: string, guestId: string): string {
  return `${roomId}:${roundId}:${guestId}`;
}

/**
 * Serializes a DrawingOperation canonically while ignoring any client-supplied sequence.
 */
function canonicalizeOperationWithoutSequence(op: DrawingOperation): string {
  if (op.type === 'stroke') {
    return JSON.stringify({
      type: op.type,
      tool: op.tool,
      color: op.color.toLowerCase(),
      size: op.size,
      opacity: op.opacity,
      points: op.points,
    });
  }
  if (op.type === 'shape') {
    return JSON.stringify({
      type: op.type,
      tool: op.tool,
      color: op.color.toLowerCase(),
      size: op.size,
      opacity: op.opacity,
      shapeMode: op.shapeMode,
      shapeThickness: op.shapeThickness,
      start: op.start,
      end: op.end,
    });
  }
  return JSON.stringify({ type: op.type });
}

export interface DrawingStreamServiceDeps {
  prisma?: Partial<RoundAuthorizationPrismaClient>;
  roundAuth?: RoundAuthorizationContext;
  now?: () => Date;
}

/**
 * Manages private per-player drawing operation streams keyed by (roomId, roundId, guestId).
 * Sequence allocation, duplicate detection, and append are synchronous and atomic.
 */
export class DrawingStreamService {
  private readonly streams = new Map<string, PrivateDrawingStream>();

  private getOrCreateStream(
    roomId: string,
    roundId: string,
    guestId: string,
  ): PrivateDrawingStream {
    const key = streamKey(roomId, roundId, guestId);
    let stream = this.streams.get(key);
    if (!stream) {
      stream = {
        roomId,
        roundId,
        guestId,
        operations: [],
        byClientOpId: new Map(),
        locked: false,
      };
      this.streams.set(key, stream);
    }
    return stream;
  }

  /**
   * Synchronously validates lock/limit/idempotency, assigns the next monotonic
   * server sequence starting at 0, and appends the canonical operation.
   */
  appendAuthorizedOperation(params: {
    roomId: string;
    roundId: string;
    guestId: string;
    clientOperationId: string;
    operation: DrawingOperation;
  }): DrawingOperationAck {
    const stream = this.getOrCreateStream(
      params.roomId,
      params.roundId,
      params.guestId,
    );

    const canonicalPayload = canonicalizeOperationWithoutSequence(
      params.operation,
    );
    const existing = stream.byClientOpId.get(params.clientOperationId);
    if (existing) {
      if (existing.canonicalPayload === canonicalPayload) {
        return drawingOperationAckSchema.parse({
          sequence: existing.sequence,
          clientOperationId: params.clientOperationId,
        });
      }
      throw new AppError(
        409,
        'CONFLICT',
        'Operation ID was already used with a different payload.',
      );
    }

    if (stream.locked) {
      throw new AppError(
        409,
        'CONFLICT',
        'Your drawing has already been submitted and locked.',
      );
    }

    if (stream.operations.length >= MAX_DRAWING_OPERATIONS_REPLAY) {
      throw new AppError(
        409,
        'CONFLICT',
        'Maximum drawing operation limit reached for this round.',
      );
    }

    const sequence = stream.operations.length;
    const canonicalOperation: DrawingOperation = {
      ...params.operation,
      sequence,
    };

    stream.operations.push(canonicalOperation);
    stream.byClientOpId.set(params.clientOperationId, {
      sequence,
      canonicalPayload,
    });

    return drawingOperationAckSchema.parse({
      sequence,
      clientOperationId: params.clientOperationId,
    });
  }

  /**
   * Authenticates/authorizes the round and atomically appends the drawing operation
   * into the sender's private stream without exposing it to the opponent.
   */
  async acceptOperation(
    guest: GuestIdentity,
    rawPayload: unknown,
    deps: DrawingStreamServiceDeps = {},
  ): Promise<DrawingOperationAck> {
    const parsed = drawingOperationPayloadSchema.parse(rawPayload);
    const roundAuth =
      deps.roundAuth ?? createPrismaRoundAuthorizationContext(deps.prisma);
    const now = deps.now ? deps.now() : new Date();

    await roundAuth.authorizeDrawingRound(
      guest,
      parsed.roomId,
      parsed.roundId,
      now,
    );

    return this.appendAuthorizedOperation({
      roomId: parsed.roomId,
      roundId: parsed.roundId,
      guestId: guest.guestId,
      clientOperationId: parsed.clientOperationId,
      operation: parsed.operation,
    });
  }

  /**
   * Marks a player's private stream as locked upon submission so late operations
   * racing with submission are rejected synchronously.
   */
  lockStream(roomId: string, roundId: string, guestId: string): void {
    const stream = this.getOrCreateStream(roomId, roundId, guestId);
    stream.locked = true;
  }

  /**
   * Returns a shallow copy of the player's own private operations for self-recovery
   * or server-side submission/reveal handoff (never for opponent access during active play).
   */
  getOwnOperations(
    roomId: string,
    roundId: string,
    guestId: string,
  ): DrawingOperation[] {
    const stream = this.streams.get(streamKey(roomId, roundId, guestId));
    return stream ? [...stream.operations] : [];
  }

  hasRoomStreams(roomId: string): boolean {
    for (const stream of this.streams.values()) {
      if (stream.roomId === roomId) {
        return true;
      }
    }
    return false;
  }

  clearRoom(roomId: string): void {
    for (const [key, stream] of this.streams.entries()) {
      if (stream.roomId === roomId) {
        this.streams.delete(key);
      }
    }
  }

  clearAll(): void {
    this.streams.clear();
  }
}

export const defaultDrawingStreamService = new DrawingStreamService();
