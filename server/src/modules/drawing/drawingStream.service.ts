import { createHash } from 'node:crypto';
import {
  DEFAULT_HISTORY_LIMIT,
  DRAWING_MAX_BATCHES_PER_WINDOW,
  DRAWING_MAX_OPS_PER_WINDOW,
  DRAWING_RATE_LIMIT_WINDOW_MS,
  DRAWING_READ_ALLOWED_MATCH_STATUSES,
  DRAWING_READ_ALLOWED_ROOM_STATUSES,
  DRAWING_SNAPSHOT_OP_INTERVAL,
  DRAWING_SNAPSHOT_VERSION,
  drawingBatchAckSchema,
  drawingBatchPayloadSchema,
  drawingOperationAckSchema,
  drawingOperationPayloadSchema,
  drawingSnapshotSchema,
  drawingSyncPayloadSchema,
  drawingSyncResponseSchema,
  IN_ROUND_ALLOWED_STATUSES,
  MAX_DRAWING_BATCH_BYTES,
  MAX_DRAWING_COMMANDS_PER_ROUND,
  MAX_DRAWING_OPERATIONS_REPLAY,
  MAX_DRAWING_SNAPSHOT_BYTES,
  type DrawingBatchAck,
  type DrawingCommandOperation,
  type DrawingOperation,
  type DrawingOperationAck,
  type DrawingSnapshot,
  type DrawingSyncResponse,
  type GuestIdentity,
  type NormalizedPoint,
  type StoredCommandEntry,
  type StoredDrawableEntry,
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

export interface AuthorizedDrawingRoundRead extends AuthorizedDrawingRound {
  isWritable: boolean;
}

export interface RoundAuthorizationContext {
  authorizeDrawingRound(
    guest: GuestIdentity,
    roomId: string,
    roundId: string,
    now?: Date,
  ): Promise<AuthorizedDrawingRound>;
  authorizeDrawingRoundForRead?(
    guest: GuestIdentity,
    roomId: string,
    roundId: string,
    now?: Date,
  ): Promise<AuthorizedDrawingRoundRead>;
}

/**
 * Production fail-closed round authorization backed by PostgreSQL Room, Match,
 * Round, and DrawingSubmission records. Never trusts client-supplied state.
 */
export function createPrismaRoundAuthorizationContext(
  prismaInput?: Partial<RoundAuthorizationPrismaClient>,
): RoundAuthorizationContext {
  const resolvePrisma = (): RoundAuthorizationPrismaClient => {
    const fallbackPrisma =
      prismaInput?.room && prismaInput?.round
        ? (prismaInput as RoundAuthorizationPrismaClient)
        : undefined;
    return fallbackPrisma ?? getPrismaClient();
  };

  const authorizeDrawingRoundForRead = async (
    guest: GuestIdentity,
    roomId: string,
    roundId: string,
    now: Date = new Date(),
  ): Promise<AuthorizedDrawingRoundRead> => {
    const prisma = resolvePrisma();

    const roomContext = await authorizeRoomMember(prisma, guest, roomId, {
      allowedStatuses: DRAWING_READ_ALLOWED_ROOM_STATUSES,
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

    const isAllowedMatchStatus = (
      DRAWING_READ_ALLOWED_MATCH_STATUSES as readonly string[]
    ).includes(round.match.status);
    if (!isAllowedMatchStatus) {
      throw new AppError(
        409,
        'CONFLICT',
        'This match is not in a valid state for drawing access.',
      );
    }

    if (round.status !== 'ACTIVE' && round.status !== 'ENDED') {
      throw new AppError(409, 'CONFLICT', 'This round has not started yet.');
    }

    const hasPlayerSubmitted = round.submissions.some(
      (submission) => submission.guestId === guest.guestId,
    );
    const isRoomInRound = (
      IN_ROUND_ALLOWED_STATUSES as readonly string[]
    ).includes(roomContext.room.status);
    const isMatchInRound = (
      IN_ROUND_ALLOWED_STATUSES as readonly string[]
    ).includes(round.match.status);

    const isWritable =
      isRoomInRound &&
      isMatchInRound &&
      round.status === 'ACTIVE' &&
      round.endedAt === null &&
      round.endsAt !== null &&
      now.getTime() < round.endsAt.getTime() &&
      !hasPlayerSubmitted;

    return {
      roomId,
      roundId: round.id,
      matchId: round.matchId,
      isWritable,
    };
  };

  return {
    authorizeDrawingRoundForRead,
    async authorizeDrawingRound(
      guest: GuestIdentity,
      roomId: string,
      roundId: string,
      now: Date = new Date(),
    ): Promise<AuthorizedDrawingRound> {
      const auth = await authorizeDrawingRoundForRead(
        guest,
        roomId,
        roundId,
        now,
      );
      if (!auth.isWritable) {
        throw new AppError(
          409,
          'CONFLICT',
          'This round is no longer accepting drawing operations.',
        );
      }
      return {
        roomId: auth.roomId,
        roundId: auth.roundId,
        matchId: auth.matchId,
      };
    },
  };
}

interface StoredOperationMeta {
  sequence: number;
  payloadHash: string;
}

interface PrivateDrawingStream {
  roomId: string;
  roundId: string;
  guestId: string;
  nextSequence: number;
  baseOperations: StoredDrawableEntry[];
  undoableOperations: StoredDrawableEntry[];
  redoOperations: StoredDrawableEntry[];
  recentCommands: StoredCommandEntry[];
  snapshots: DrawingSnapshot[];
  byClientOpId: Map<string, StoredOperationMeta>;
  locked: boolean;
}

interface RateLimitWindowEntry {
  timestampMs: number;
  opCount: number;
}

class DrawingRateLimitStore {
  private readonly windows = new Map<string, RateLimitWindowEntry[]>();

  private getPrunedEntries(
    roomId: string,
    guestId: string,
    nowMs: number,
  ): RateLimitWindowEntry[] {
    const key = `${roomId}:${guestId}`;
    const existing = this.windows.get(key);
    if (!existing) {
      return [];
    }
    const cutoff = nowMs - DRAWING_RATE_LIMIT_WINDOW_MS;
    const active = existing.filter((entry) => entry.timestampMs > cutoff);
    if (active.length === 0) {
      this.windows.delete(key);
    } else if (active.length !== existing.length) {
      this.windows.set(key, active);
    }
    return active;
  }

  assertWithinLimit(
    roomId: string,
    guestId: string,
    opCount: number,
    nowMs: number,
  ): void {
    const active = this.getPrunedEntries(roomId, guestId, nowMs);
    const totalOps = active.reduce((sum, entry) => sum + entry.opCount, 0);
    if (
      active.length >= DRAWING_MAX_BATCHES_PER_WINDOW ||
      totalOps + opCount > DRAWING_MAX_OPS_PER_WINDOW
    ) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Drawing rate limit exceeded. Please slow down briefly.',
      );
    }
  }

  consume(
    roomId: string,
    guestId: string,
    opCount: number,
    nowMs: number,
  ): void {
    this.assertWithinLimit(roomId, guestId, opCount, nowMs);
    const key = `${roomId}:${guestId}`;
    const active = this.getPrunedEntries(roomId, guestId, nowMs);
    active.push({ timestampMs: nowMs, opCount });
    this.windows.set(key, active);
  }

  clearRoom(roomId: string): void {
    const prefix = `${roomId}:`;
    for (const key of this.windows.keys()) {
      if (key.startsWith(prefix)) {
        this.windows.delete(key);
      }
    }
  }

  clearAll(): void {
    this.windows.clear();
  }
}

function streamKey(roomId: string, roundId: string, guestId: string): string {
  return `${roomId}:${roundId}:${guestId}`;
}

function normalizeNumber(value: number): number {
  return value === 0 ? 0 : value;
}

function canonicalPoint(point: NormalizedPoint): string {
  return `{"x":${normalizeNumber(point.x)},"y":${normalizeNumber(point.y)}}`;
}

/**
 * Deterministically serializes a DrawingCommandOperation while omitting sequence
 * and normalizing nested point key order so property order never causes false conflicts.
 */
function canonicalizeCommandWithoutSequence(
  op: DrawingCommandOperation,
): string {
  if (op.type === 'stroke') {
    return `{"type":"stroke","tool":${JSON.stringify(op.tool)},"color":${JSON.stringify(op.color.toLowerCase())},"size":${normalizeNumber(op.size)},"opacity":${normalizeNumber(op.opacity)},"points":[${op.points.map(canonicalPoint).join(',')}]}`;
  }
  if (op.type === 'shape') {
    return `{"type":"shape","tool":${JSON.stringify(op.tool)},"color":${JSON.stringify(op.color.toLowerCase())},"size":${normalizeNumber(op.size)},"opacity":${normalizeNumber(op.opacity)},"shapeMode":${JSON.stringify(op.shapeMode)},"shapeThickness":${normalizeNumber(op.shapeThickness)},"start":${canonicalPoint(op.start)},"end":${canonicalPoint(op.end)}}`;
  }
  if (op.type === 'clear') {
    return '{"type":"clear"}';
  }
  if (op.type === 'undo') {
    return `{"type":"undo","targetClientOperationId":${JSON.stringify(op.targetClientOperationId)}}`;
  }
  return `{"type":"redo","targetClientOperationId":${JSON.stringify(op.targetClientOperationId)}}`;
}

function hashCanonicalCommand(op: DrawingCommandOperation): string {
  return createHash('sha256')
    .update(canonicalizeCommandWithoutSequence(op), 'utf8')
    .digest('hex');
}

function assertBatchByteLimit(rawPayload: unknown): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(rawPayload);
  } catch {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Drawing batch payload is not serializable.',
    );
  }
  if (typeof serialized !== 'string') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Drawing batch payload must be an object.',
    );
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_DRAWING_BATCH_BYTES) {
    throw new AppError(
      413,
      'VALIDATION_ERROR',
      `Drawing batch payload exceeds maximum size of ${MAX_DRAWING_BATCH_BYTES} bytes.`,
    );
  }
}

function createEmptySnapshot(
  roomId: string,
  roundId: string,
  guestId: string,
  now: Date,
): DrawingSnapshot {
  return drawingSnapshotSchema.parse({
    version: DRAWING_SNAPSHOT_VERSION,
    roomId,
    roundId,
    guestId,
    lastSequence: -1,
    baseOperations: [],
    undoableOperations: [],
    redoOperations: [],
    createdAt: now.toISOString(),
  });
}

function isSnapshotUsable(
  snapshot: unknown,
  expectedRoomId: string,
  expectedRoundId: string,
  expectedGuestId: string,
): snapshot is DrawingSnapshot {
  const parsed = drawingSnapshotSchema.safeParse(snapshot);
  if (!parsed.success) {
    return false;
  }
  const snap = parsed.data;
  if (
    snap.roomId !== expectedRoomId ||
    snap.roundId !== expectedRoundId ||
    snap.guestId !== expectedGuestId
  ) {
    return false;
  }
  if (
    snap.baseOperations.length + snap.undoableOperations.length >
    MAX_DRAWING_OPERATIONS_REPLAY
  ) {
    return false;
  }
  try {
    return (
      Buffer.byteLength(JSON.stringify(snap), 'utf8') <=
      MAX_DRAWING_SNAPSHOT_BYTES
    );
  } catch {
    return false;
  }
}

function collectContiguousCommandsAfter(
  commands: ReadonlyArray<StoredCommandEntry>,
  afterSequence: number,
  headSequence: number,
): StoredCommandEntry[] | null {
  if (afterSequence === headSequence) {
    return [];
  }
  const expectedStart = afterSequence + 1;
  const collected: StoredCommandEntry[] = [];
  let expectedNext = expectedStart;

  for (const entry of commands) {
    if (entry.sequence < expectedStart) {
      continue;
    }
    if (entry.sequence !== expectedNext) {
      return null;
    }
    collected.push(entry);
    expectedNext++;
  }

  if (expectedNext !== headSequence + 1) {
    return null;
  }
  return collected;
}

export interface DrawingStreamServiceDeps {
  prisma?: Partial<RoundAuthorizationPrismaClient>;
  roundAuth?: RoundAuthorizationContext;
  now?: () => Date;
  assertActiveSocket?: () => void;
}

/**
 * Manages private per-player drawing operation streams keyed by (roomId, roundId, guestId).
 * Sequence allocation, duplicate detection, and batch commit are synchronous and atomic.
 */
export class DrawingStreamService {
  private readonly streams = new Map<string, PrivateDrawingStream>();
  private readonly rateLimitStore = new DrawingRateLimitStore();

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
        nextSequence: 0,
        baseOperations: [],
        undoableOperations: [],
        redoOperations: [],
        recentCommands: [],
        snapshots: [],
        byClientOpId: new Map(),
        locked: false,
      };
      this.streams.set(key, stream);
    }
    return stream;
  }

  private applyBatchSync(params: {
    roomId: string;
    roundId: string;
    guestId: string;
    isWritable: boolean;
    nowMs: number;
    consumeRateLimit: boolean;
    items: ReadonlyArray<{
      clientOperationId: string;
      operation: DrawingCommandOperation;
    }>;
  }): DrawingBatchAck {
    const key = streamKey(params.roomId, params.roundId, params.guestId);
    const existingStream = this.streams.get(key);

    let virtualNextSequence = existingStream?.nextSequence ?? 0;
    const virtualBase = existingStream
      ? [...existingStream.baseOperations]
      : [];
    const virtualUndoable = existingStream
      ? [...existingStream.undoableOperations]
      : [];
    const virtualRedo = existingStream
      ? [...existingStream.redoOperations]
      : [];
    const seenInBatch = new Map<string, StoredOperationMeta>();
    const newCommandEntries: StoredCommandEntry[] = [];
    const ackItems: DrawingOperationAck[] = [];
    let newOpsCount = 0;

    for (const item of params.items) {
      const payloadHash = hashCanonicalCommand(item.operation);
      const existingMeta =
        existingStream?.byClientOpId.get(item.clientOperationId) ??
        seenInBatch.get(item.clientOperationId);

      if (existingMeta) {
        if (existingMeta.payloadHash !== payloadHash) {
          throw new AppError(
            409,
            'CONFLICT',
            'Operation ID was already used with a different payload.',
          );
        }
        ackItems.push(
          drawingOperationAckSchema.parse({
            sequence: existingMeta.sequence,
            clientOperationId: item.clientOperationId,
          }),
        );
        continue;
      }

      if (!params.isWritable || existingStream?.locked) {
        throw new AppError(
          409,
          'CONFLICT',
          'Your drawing has already been submitted and locked.',
        );
      }

      if (virtualNextSequence >= MAX_DRAWING_COMMANDS_PER_ROUND) {
        throw new AppError(
          409,
          'CONFLICT',
          'Maximum drawing command limit reached for this round.',
        );
      }

      const sequence = virtualNextSequence++;

      if (
        item.operation.type === 'stroke' ||
        item.operation.type === 'shape' ||
        item.operation.type === 'clear'
      ) {
        if (
          virtualBase.length + virtualUndoable.length >=
          MAX_DRAWING_OPERATIONS_REPLAY
        ) {
          throw new AppError(
            409,
            'CONFLICT',
            'Maximum drawing operation limit reached for this round.',
          );
        }

        const canonicalOperation: DrawingOperation = {
          ...item.operation,
          sequence,
        };
        virtualUndoable.push({
          clientOperationId: item.clientOperationId,
          sequence,
          operation: canonicalOperation,
        });
        virtualRedo.length = 0;

        if (virtualUndoable.length > DEFAULT_HISTORY_LIMIT) {
          const evicted = virtualUndoable.shift();
          if (evicted) {
            virtualBase.push(evicted);
          }
        }
        newCommandEntries.push({
          clientOperationId: item.clientOperationId,
          sequence,
          operation: canonicalOperation,
        });
      } else if (item.operation.type === 'undo') {
        const topUndoable = virtualUndoable[virtualUndoable.length - 1];
        if (
          !topUndoable ||
          topUndoable.clientOperationId !==
            item.operation.targetClientOperationId
        ) {
          throw new AppError(
            409,
            'CONFLICT',
            'Undo target is not the latest undoable operation.',
          );
        }
        virtualUndoable.pop();
        virtualRedo.push(topUndoable);
        newCommandEntries.push({
          clientOperationId: item.clientOperationId,
          sequence,
          operation: { ...item.operation, sequence },
        });
      } else {
        const topRedo = virtualRedo[virtualRedo.length - 1];
        if (
          !topRedo ||
          topRedo.clientOperationId !== item.operation.targetClientOperationId
        ) {
          throw new AppError(
            409,
            'CONFLICT',
            'Redo target is not the latest undone operation.',
          );
        }
        virtualRedo.pop();
        virtualUndoable.push(topRedo);
        newCommandEntries.push({
          clientOperationId: item.clientOperationId,
          sequence,
          operation: { ...item.operation, sequence },
        });
      }

      seenInBatch.set(item.clientOperationId, { sequence, payloadHash });
      newOpsCount++;
      ackItems.push(
        drawingOperationAckSchema.parse({
          sequence,
          clientOperationId: item.clientOperationId,
        }),
      );
    }

    if (params.consumeRateLimit) {
      this.rateLimitStore.consume(
        params.roomId,
        params.guestId,
        newOpsCount,
        params.nowMs,
      );
    }

    if (newOpsCount > 0) {
      const stream = this.getOrCreateStream(
        params.roomId,
        params.roundId,
        params.guestId,
      );
      stream.nextSequence = virtualNextSequence;
      stream.baseOperations = virtualBase;
      stream.undoableOperations = virtualUndoable;
      stream.redoOperations = virtualRedo;
      stream.recentCommands.push(...newCommandEntries);
      for (const [clientOpId, meta] of seenInBatch.entries()) {
        stream.byClientOpId.set(clientOpId, meta);
      }
      this.maybeCreateSnapshotCheckpoint(stream, new Date(params.nowMs));
    }

    return drawingBatchAckSchema.parse({
      lastAcceptedSequence: virtualNextSequence - 1,
      accepted: ackItems,
    });
  }

  /**
   * Synchronously validates lock/limit/idempotency, assigns the next monotonic
   * server sequence starting at 0, and appends a single canonical operation.
   */
  appendAuthorizedOperation(params: {
    roomId: string;
    roundId: string;
    guestId: string;
    clientOperationId: string;
    operation: DrawingOperation;
  }): DrawingOperationAck {
    const stream = this.streams.get(
      streamKey(params.roomId, params.roundId, params.guestId),
    );
    const ack = this.applyBatchSync({
      roomId: params.roomId,
      roundId: params.roundId,
      guestId: params.guestId,
      isWritable: !(stream?.locked ?? false),
      nowMs: Date.now(),
      consumeRateLimit: false,
      items: [
        {
          clientOperationId: params.clientOperationId,
          operation: params.operation,
        },
      ],
    });
    return ack.accepted[0]!;
  }

  /**
   * Authenticates/authorizes the round and atomically appends a single drawing operation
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

    let isWritable = true;
    if (roundAuth.authorizeDrawingRoundForRead) {
      const auth = await roundAuth.authorizeDrawingRoundForRead(
        guest,
        parsed.roomId,
        parsed.roundId,
        now,
      );
      isWritable = auth.isWritable;
    } else {
      await roundAuth.authorizeDrawingRound(
        guest,
        parsed.roomId,
        parsed.roundId,
        now,
      );
    }

    deps.assertActiveSocket?.();

    const ack = this.applyBatchSync({
      roomId: parsed.roomId,
      roundId: parsed.roundId,
      guestId: guest.guestId,
      isWritable,
      nowMs: now.getTime(),
      consumeRateLimit: true,
      items: [
        {
          clientOperationId: parsed.clientOperationId,
          operation: parsed.operation,
        },
      ],
    });
    return ack.accepted[0]!;
  }

  /**
   * Validates, authorizes, rate-limits, and atomically commits a batch of drawing
   * commands into the sender's private stream without exposing it to the opponent.
   */
  async acceptBatch(
    guest: GuestIdentity,
    rawPayload: unknown,
    deps: DrawingStreamServiceDeps = {},
  ): Promise<DrawingBatchAck> {
    assertBatchByteLimit(rawPayload);
    const parsed = drawingBatchPayloadSchema.parse(rawPayload);
    const now = deps.now ? deps.now() : new Date();
    const nowMs = now.getTime();

    this.rateLimitStore.assertWithinLimit(
      parsed.roomId,
      guest.guestId,
      0,
      nowMs,
    );

    const roundAuth =
      deps.roundAuth ?? createPrismaRoundAuthorizationContext(deps.prisma);

    let isWritable = true;
    if (roundAuth.authorizeDrawingRoundForRead) {
      const auth = await roundAuth.authorizeDrawingRoundForRead(
        guest,
        parsed.roomId,
        parsed.roundId,
        now,
      );
      isWritable = auth.isWritable;
    } else {
      await roundAuth.authorizeDrawingRound(
        guest,
        parsed.roomId,
        parsed.roundId,
        now,
      );
    }

    deps.assertActiveSocket?.();

    return this.applyBatchSync({
      roomId: parsed.roomId,
      roundId: parsed.roundId,
      guestId: guest.guestId,
      isWritable,
      nowMs,
      consumeRateLimit: true,
      items: parsed.operations,
    });
  }

  private maybeCreateSnapshotCheckpoint(
    stream: PrivateDrawingStream,
    now: Date,
  ): void {
    const lastSnapshotSeq =
      stream.snapshots.length > 0
        ? stream.snapshots[stream.snapshots.length - 1]!.lastSequence
        : -1;
    const opsSinceLastSnapshot = stream.nextSequence - 1 - lastSnapshotSeq;
    if (opsSinceLastSnapshot < DRAWING_SNAPSHOT_OP_INTERVAL) {
      return;
    }

    const candidate: DrawingSnapshot = {
      version: DRAWING_SNAPSHOT_VERSION,
      roomId: stream.roomId,
      roundId: stream.roundId,
      guestId: stream.guestId,
      lastSequence: stream.nextSequence - 1,
      baseOperations: stream.baseOperations.map((entry) => ({ ...entry })),
      undoableOperations: stream.undoableOperations.map((entry) => ({
        ...entry,
      })),
      redoOperations: stream.redoOperations.map((entry) => ({ ...entry })),
      createdAt: now.toISOString(),
    };

    if (
      !isSnapshotUsable(
        candidate,
        stream.roomId,
        stream.roundId,
        stream.guestId,
      )
    ) {
      return;
    }

    stream.snapshots.push(candidate);
    if (stream.snapshots.length > 2) {
      const evictedSnapshot = stream.snapshots.shift();
      if (evictedSnapshot) {
        const minRetainedSeq = stream.snapshots[0]!.lastSequence;
        stream.recentCommands = stream.recentCommands.filter(
          (cmd) => cmd.sequence > minRetainedSeq,
        );
      }
    }
  }

  /**
   * Authorizes and recovers the authenticated player's own private drawing stream
   * using contiguous delta operations or the latest valid snapshot + subsequent ops.
   */
  async recoverStream(
    guest: GuestIdentity,
    rawPayload: unknown,
    deps: DrawingStreamServiceDeps = {},
  ): Promise<DrawingSyncResponse> {
    const parsed = drawingSyncPayloadSchema.parse(rawPayload);
    const roundAuth =
      deps.roundAuth ?? createPrismaRoundAuthorizationContext(deps.prisma);
    const now = deps.now ? deps.now() : new Date();

    if (roundAuth.authorizeDrawingRoundForRead) {
      await roundAuth.authorizeDrawingRoundForRead(
        guest,
        parsed.roomId,
        parsed.roundId,
        now,
      );
    } else {
      await roundAuth.authorizeDrawingRound(
        guest,
        parsed.roomId,
        parsed.roundId,
        now,
      );
    }

    deps.assertActiveSocket?.();

    const stream = this.streams.get(
      streamKey(parsed.roomId, parsed.roundId, guest.guestId),
    );
    const headSequence = stream ? stream.nextSequence - 1 : -1;

    if (parsed.lastKnownSequence > headSequence) {
      throw new AppError(
        409,
        'CONFLICT',
        'Cannot sync from a future sequence number ahead of the server stream.',
      );
    }

    if (!stream || headSequence === -1) {
      return drawingSyncResponseSchema.parse({
        mode: 'delta',
        roomId: parsed.roomId,
        roundId: parsed.roundId,
        lastSequence: -1,
        operations: [],
      });
    }

    if (parsed.lastKnownSequence === headSequence) {
      return drawingSyncResponseSchema.parse({
        mode: 'delta',
        roomId: parsed.roomId,
        roundId: parsed.roundId,
        lastSequence: headSequence,
        operations: [],
      });
    }

    // Try contiguous delta recovery when client already has a valid sequence >= 0
    if (parsed.lastKnownSequence >= 0) {
      const deltaOps = collectContiguousCommandsAfter(
        stream.recentCommands,
        parsed.lastKnownSequence,
        headSequence,
      );
      if (
        deltaOps !== null &&
        deltaOps.length <= MAX_DRAWING_OPERATIONS_REPLAY
      ) {
        return drawingSyncResponseSchema.parse({
          mode: 'delta',
          roomId: parsed.roomId,
          roundId: parsed.roundId,
          lastSequence: headSequence,
          operations: deltaOps,
        });
      }
    }

    // Try snapshots from newest to oldest, verifying schema, size, and contiguous subsequent ops
    for (let i = stream.snapshots.length - 1; i >= 0; i--) {
      const candidate = stream.snapshots[i];
      if (
        !isSnapshotUsable(
          candidate,
          parsed.roomId,
          parsed.roundId,
          guest.guestId,
        )
      ) {
        continue;
      }
      const subsequentOps = collectContiguousCommandsAfter(
        stream.recentCommands,
        candidate.lastSequence,
        headSequence,
      );
      if (subsequentOps === null) {
        continue;
      }
      if (subsequentOps.length > MAX_DRAWING_OPERATIONS_REPLAY) {
        throw new AppError(
          409,
          'CONFLICT',
          'Recovery replay limit exceeded for subsequent operations.',
        );
      }
      return drawingSyncResponseSchema.parse({
        mode: 'snapshot',
        roomId: parsed.roomId,
        roundId: parsed.roundId,
        snapshot: candidate,
        subsequentOperations: subsequentOps,
      });
    }

    // Fallback to full replay from -1 when no valid snapshot exists
    const fullReplayOps = collectContiguousCommandsAfter(
      stream.recentCommands,
      -1,
      headSequence,
    );
    if (fullReplayOps === null) {
      throw new AppError(
        409,
        'CONFLICT',
        'Drawing stream history is non-contiguous and cannot be safely recovered.',
      );
    }
    if (fullReplayOps.length > MAX_DRAWING_OPERATIONS_REPLAY) {
      throw new AppError(
        409,
        'CONFLICT',
        'Drawing stream exceeds maximum replay limit without a valid snapshot.',
      );
    }

    return drawingSyncResponseSchema.parse({
      mode: 'snapshot',
      roomId: parsed.roomId,
      roundId: parsed.roundId,
      snapshot: createEmptySnapshot(
        parsed.roomId,
        parsed.roundId,
        guest.guestId,
        now,
      ),
      subsequentOperations: fullReplayOps,
    });
  }

  /**
   * Returns the latest valid snapshot for the player's own private stream, if any.
   */
  getLatestOwnSnapshot(
    roomId: string,
    roundId: string,
    guestId: string,
  ): DrawingSnapshot | null {
    const stream = this.streams.get(streamKey(roomId, roundId, guestId));
    if (!stream) {
      return null;
    }
    for (let i = stream.snapshots.length - 1; i >= 0; i--) {
      const snap = stream.snapshots[i];
      if (isSnapshotUsable(snap, roomId, roundId, guestId)) {
        return snap;
      }
    }
    return null;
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
   * Returns a shallow copy of the player's own effective drawable operations
   * for self-recovery or server-side submission/reveal handoff.
   */
  getOwnOperations(
    roomId: string,
    roundId: string,
    guestId: string,
  ): DrawingOperation[] {
    const stream = this.streams.get(streamKey(roomId, roundId, guestId));
    if (!stream) {
      return [];
    }
    return [...stream.baseOperations, ...stream.undoableOperations].map(
      (entry) => entry.operation,
    );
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
    this.rateLimitStore.clearRoom(roomId);
  }

  clearAll(): void {
    this.streams.clear();
    this.rateLimitStore.clearAll();
  }
}

export const defaultDrawingStreamService = new DrawingStreamService();
