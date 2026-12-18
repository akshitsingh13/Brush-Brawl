import {
  DRAWING_SYNC_INTERVAL_MS,
  drawingBatchAckSchema,
  drawingBatchPayloadSchema,
  drawingCommandOperationSchema,
  MAX_DRAWING_BATCH_BYTES,
  MAX_DRAWING_BATCH_SIZE,
  MAX_DRAWING_COMMANDS_PER_ROUND,
  roundSubmitPayloadSchema,
  roundSubmittedPayloadSchema,
  SOCKET_EVENTS,
  type ApiErrorCode,
  type ClientToServerEvents,
  type DrawingBatchAck,
  type DrawingBatchItem,
  type DrawingBatchPayload,
  type DrawingCommandOperation,
  type DrawingOperation,
  type NormalizedPoint,
  type RoundSubmittedPayload,
  type ServerToClientEvents,
  type SocketAck,
} from '@draw-battle/shared';
import type { Socket } from 'socket.io-client';
import type {
  CommittedDrawingCommand,
  DrawingEngine,
  KnownAcceptedOperation,
} from '../canvas/DrawingEngine';

export type DrawingSyncStatus =
  'idle' | 'syncing' | 'disconnected' | 'error' | 'locked';

export interface DrawingSyncState {
  readonly status: DrawingSyncStatus;
  readonly pendingCount: number;
  readonly lastKnownSequence: number;
  readonly lastError: string | null;
}

export interface DrawingRoundContext {
  readonly roomId: string;
  readonly roundId: string;
}

export interface ApplyRestoredSnapshotParams {
  readonly roomId: string;
  readonly roundId: string;
  readonly lastSequence: number;
  readonly knownAcceptedOperations?: ReadonlyArray<KnownAcceptedOperation>;
}

export type DrawingSyncSocket = Pick<
  Socket<ServerToClientEvents, ClientToServerEvents>,
  'connected' | 'emit'
> &
  Partial<
    Pick<Socket<ServerToClientEvents, ClientToServerEvents>, 'on' | 'off'>
  >;

export interface DrawingSyncControllerOptions {
  socket: DrawingSyncSocket | null;
  roomId?: string | null;
  roundId?: string | null;
  batchDelayMs?: number;
  ackTimeoutMs?: number;
  syncIntervalMs?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
}

interface OutboxEntry {
  readonly clientOperationId: string;
  readonly operation: CommittedDrawingCommand['operation'];
  status: 'pending' | 'inFlight';
}

interface RoundOutboxState {
  readonly roomId: string;
  readonly roundId: string;
  outbox: OutboxEntry[];
  readonly pendingIds: Set<string>;
  readonly acknowledgedIds: Map<string, number>;
  readonly acknowledgedPayloads: Map<string, string>;
  inFlightIds: Set<string> | null;
  totalEnqueuedCount: number;
  lastKnownSequence: number;
  retryAttempt: number;
  locked: boolean;
  submissionConfirmed: boolean;
  confirmedSubmission: RoundSubmittedPayload | null;
  pendingSubmit: {
    promise: Promise<RoundSubmittedPayload>;
    resolve: (payload: RoundSubmittedPayload) => void;
    reject: (error: Error) => void;
    cancelTimeout: () => void;
  } | null;
  status: DrawingSyncStatus;
  lastError: string | null;
  epoch: number;
}

const PERMANENT_ERROR_CODES = new Set<ApiErrorCode>([
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
]);

const textEncoder = new TextEncoder();

function serializedByteLength(value: unknown): number {
  return textEncoder.encode(JSON.stringify(value)).length;
}

function normalizeNumber(value: number): number {
  return value === 0 ? 0 : value;
}

function canonicalPoint(point: NormalizedPoint): string {
  return `{"x":${normalizeNumber(point.x)},"y":${normalizeNumber(point.y)}}`;
}

function canonicalizeCommand(op: DrawingCommandOperation): string {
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

function roundKey(roomId: string, roundId: string): string {
  return `${roomId}:${roundId}`;
}

function createRoundOutboxState(
  roomId: string,
  roundId: string,
): RoundOutboxState {
  return {
    roomId,
    roundId,
    outbox: [],
    pendingIds: new Set(),
    acknowledgedIds: new Map(),
    acknowledgedPayloads: new Map(),
    inFlightIds: null,
    totalEnqueuedCount: 0,
    lastKnownSequence: -1,
    retryAttempt: 0,
    locked: false,
    submissionConfirmed: false,
    confirmedSubmission: null,
    pendingSubmit: null,
    status: 'idle',
    lastError: null,
    epoch: 0,
  };
}

/**
 * Framework-independent client drawing synchronization coordinator.
 * Maintains per-round isolated in-memory outboxes so unacknowledged commands are
 * never silently discarded across round switches, socket replacements, or hook cleanup.
 */
export class DrawingSyncController {
  private socket: DrawingSyncSocket | null;
  private readonly batchDelayMs: number;
  private readonly ackTimeoutMs: number;
  private readonly syncIntervalMs: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;

  private activeRoomId: string | null = null;
  private activeRoundId: string | null = null;
  private readonly rounds = new Map<string, RoundOutboxState>();
  private socketEpoch = 0;
  private stopped = false;

  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;

  private detachEngine: (() => void) | null = null;
  private readonly stateListeners = new Set<
    (state: DrawingSyncState) => void
  >();

  constructor(options: DrawingSyncControllerOptions) {
    this.socket = options.socket;
    this.batchDelayMs = options.batchDelayMs ?? 250;
    this.ackTimeoutMs = options.ackTimeoutMs ?? 5_000;
    this.syncIntervalMs = options.syncIntervalMs ?? DRAWING_SYNC_INTERVAL_MS;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 500;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 10_000;

    if (options.roomId && options.roundId) {
      this.activeRoomId = options.roomId;
      this.activeRoundId = options.roundId;
      this.getOrCreateRound(options.roomId, options.roundId);
      this.startPeriodicSync();
    }
  }

  private getOrCreateRound(roomId: string, roundId: string): RoundOutboxState {
    const key = roundKey(roomId, roundId);
    let state = this.rounds.get(key);
    if (!state) {
      state = createRoundOutboxState(roomId, roundId);
      this.rounds.set(key, state);
    }
    return state;
  }

  private getActiveRound(): RoundOutboxState | null {
    if (!this.activeRoomId || !this.activeRoundId) {
      return null;
    }
    return this.getOrCreateRound(this.activeRoomId, this.activeRoundId);
  }

  getState(): DrawingSyncState {
    const active = this.getActiveRound();
    if (!active) {
      return {
        status: 'idle',
        pendingCount: 0,
        lastKnownSequence: -1,
        lastError: null,
      };
    }
    return {
      status: active.status,
      pendingCount: active.outbox.length,
      lastKnownSequence: active.lastKnownSequence,
      lastError: active.lastError,
    };
  }

  getPendingCommands(
    context?: DrawingRoundContext,
  ): ReadonlyArray<CommittedDrawingCommand> {
    const target = context
      ? (this.rounds.get(roundKey(context.roomId, context.roundId)) ?? null)
      : this.getActiveRound();
    if (!target) {
      return [];
    }
    return target.outbox.map((entry) => ({
      clientOperationId: entry.clientOperationId,
      operation: entry.operation,
    }));
  }

  private cancelPendingSubmitTimer(round: RoundOutboxState): void {
    const pending = round.pendingSubmit;
    if (!pending) {
      return;
    }
    round.pendingSubmit = null;
    pending.cancelTimeout();
  }

  /**
   * Deliberate, explicit discard for a round's outbox (e.g., once a room closes
   * or the caller intentionally discards obsolete round state).
   */
  discardRoundOutbox(roomId: string, roundId: string): void {
    const key = roundKey(roomId, roundId);
    const existing = this.rounds.get(key);
    if (existing) {
      existing.epoch++;
      this.cancelPendingSubmitTimer(existing);
      this.rounds.delete(key);
    }
    if (this.activeRoomId === roomId && this.activeRoundId === roundId) {
      this.clearTimers();
      this.notifyState();
    }
  }

  subscribeState(listener: (state: DrawingSyncState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getState());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private notifyState(): void {
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      listener(snapshot);
    }
  }

  attachEngine(engine: DrawingEngine): () => void {
    this.detachEngine?.();
    const unsubscribe = engine.subscribeCommands((command) => {
      this.enqueue(command);
    });
    this.detachEngine = unsubscribe;
    return () => {
      if (this.detachEngine === unsubscribe) {
        this.detachEngine = null;
      }
      unsubscribe();
    };
  }

  /**
   * Replaces the Socket.IO client reference while preserving all pending commands
   * across all rounds and resetting any interrupted in-flight markers to pending.
   */
  setSocket(nextSocket: DrawingSyncSocket | null): void {
    if (this.socket === nextSocket) {
      return;
    }
    this.socketEpoch++;
    this.clearAckTimer();
    this.clearRetryTimer();
    const active = this.getActiveRound();
    if (active) {
      active.epoch++;
      this.resetInFlightState(active);
      if (active.outbox.length > 0 && !active.locked) {
        active.status = nextSocket?.connected ? 'idle' : 'disconnected';
      }
    }
    this.socket = nextSocket;
    this.stopped = false;
    this.notifyState();
  }

  /**
   * Switches the active room/round context without discarding unacknowledged
   * commands from previous rounds. Previous-round in-flight items revert to pending
   * and are never retried or sent under the new round's context.
   */
  setRoundContext(context: DrawingRoundContext | null): void {
    const nextRoomId = context?.roomId ?? null;
    const nextRoundId = context?.roundId ?? null;
    if (
      this.activeRoomId === nextRoomId &&
      this.activeRoundId === nextRoundId
    ) {
      return;
    }

    const previous = this.getActiveRound();
    if (previous) {
      previous.epoch++;
      this.cancelPendingSubmitTimer(previous);
      this.resetInFlightState(previous);
      if (previous.outbox.length > 0 && !previous.locked) {
        previous.status = 'idle';
      }
    }

    this.clearTimers();
    this.stopPeriodicSync();

    this.activeRoomId = nextRoomId;
    this.activeRoundId = nextRoundId;
    this.stopped = false;

    if (nextRoomId && nextRoundId) {
      this.getOrCreateRound(nextRoomId, nextRoundId);
      this.startPeriodicSync();
    }
    this.notifyState();
  }

  markLocked(): void {
    const active = this.getActiveRound();
    if (!active) {
      return;
    }
    if (active.locked && active.status === 'locked') {
      return;
    }
    active.locked = true;
    active.status = 'locked';
    this.clearBatchAndRetryTimers();
    this.notifyState();
  }

  isSubmissionConfirmed(context?: DrawingRoundContext): boolean {
    const target = context
      ? (this.rounds.get(roundKey(context.roomId, context.roundId)) ?? null)
      : this.getActiveRound();
    return Boolean(target?.submissionConfirmed);
  }

  confirmSubmission(
    payload: RoundSubmittedPayload,
    engine?: DrawingEngine | null,
  ): void {
    const round = this.getOrCreateRound(payload.roomId, payload.roundId);
    round.submissionConfirmed = true;
    round.confirmedSubmission = payload;
    round.locked = true;
    round.status = 'locked';
    if (
      this.activeRoomId === payload.roomId &&
      this.activeRoundId === payload.roundId
    ) {
      this.clearBatchAndRetryTimers();
      engine?.setReadOnly(true);
    }
    const pending = round.pendingSubmit;
    if (pending) {
      round.pendingSubmit = null;
      pending.resolve(payload);
    }
    this.notifyState();
  }

  /**
   * Atomically applies restored server sequence state and optional partial
   * known-accepted operation identities for the active round.
   *
   * - Rejects when stopped, when room/round does not match the active round,
   *   when lastSequence regresses, or when any operation identity conflicts.
   * - Reconciles only identities explicitly present in `knownAcceptedOperations`
   *   using their exact server sequences (safe under unique clientOperationId
   *   generation and server idempotency-hash enforcement); preserves all other
   *   pending outbox entries in FIFO order and schedules a batch flush when
   *   unlocked and connected.
   * - Invalidates any pre-handoff in-flight ack/retry callbacks via `epoch`.
   */
  applyRestoredSnapshotState(params: ApplyRestoredSnapshotParams): void {
    if (this.stopped) {
      throw new Error(
        'Cannot apply restored snapshot state while DrawingSyncController is stopped.',
      );
    }
    if (
      typeof params.roomId !== 'string' ||
      params.roomId.trim().length === 0 ||
      typeof params.roundId !== 'string' ||
      params.roundId.trim().length === 0
    ) {
      throw new Error('Restored snapshot handoff requires roomId and roundId.');
    }
    if (!Number.isInteger(params.lastSequence) || params.lastSequence < -1) {
      throw new RangeError(
        `Invalid restored lastSequence (${params.lastSequence}).`,
      );
    }
    if (
      this.activeRoomId !== params.roomId ||
      this.activeRoundId !== params.roundId
    ) {
      throw new Error(
        'Restored snapshot roomId/roundId does not match the active round context.',
      );
    }

    const active = this.getActiveRound()!;
    if (params.lastSequence < active.lastKnownSequence) {
      throw new RangeError(
        `Cannot apply stale snapshot sequence (${params.lastSequence}) behind lastKnownSequence (${active.lastKnownSequence}).`,
      );
    }

    const idByExistingSequence = new Map<number, string>();
    for (const [existingId, existingSeq] of active.acknowledgedIds.entries()) {
      idByExistingSequence.set(existingSeq, existingId);
    }

    const supplied = params.knownAcceptedOperations ?? [];
    const seenBatchIds = new Set<string>();
    const seenBatchSequences = new Set<number>();
    const validatedEntries: Array<{
      clientOperationId: string;
      sequence: number;
      canonicalPayload?: string;
    }> = [];

    for (const op of supplied) {
      if (
        !op ||
        typeof op.clientOperationId !== 'string' ||
        op.clientOperationId.trim().length === 0
      ) {
        throw new Error(
          'knownAcceptedOperations contains an invalid clientOperationId.',
        );
      }
      if (
        !Number.isInteger(op.sequence) ||
        op.sequence < 0 ||
        op.sequence > params.lastSequence
      ) {
        throw new RangeError(
          `Operation "${op.clientOperationId}" has invalid sequence (${op.sequence}) for lastSequence (${params.lastSequence}).`,
        );
      }
      let canonicalPayload: string | undefined;
      if (op.operation !== undefined) {
        const parsedOp = drawingCommandOperationSchema.safeParse(op.operation);
        if (!parsedOp.success) {
          throw new Error(
            `knownAcceptedOperations contains an invalid operation payload for "${op.clientOperationId}".`,
          );
        }
        canonicalPayload = canonicalizeCommand(parsedOp.data);
      }
      if (seenBatchIds.has(op.clientOperationId)) {
        throw new Error(
          `Duplicate clientOperationId "${op.clientOperationId}" in knownAcceptedOperations.`,
        );
      }
      if (seenBatchSequences.has(op.sequence)) {
        throw new Error(
          `Duplicate sequence (${op.sequence}) in knownAcceptedOperations.`,
        );
      }

      const existingSeqForId = active.acknowledgedIds.get(op.clientOperationId);
      if (existingSeqForId !== undefined && existingSeqForId !== op.sequence) {
        throw new Error(
          `Conflicting sequence (${op.sequence}) for already-acknowledged operation "${op.clientOperationId}" (existing: ${existingSeqForId}).`,
        );
      }

      if (canonicalPayload !== undefined) {
        const existingPayloadForId = active.acknowledgedPayloads.get(
          op.clientOperationId,
        );
        if (
          existingPayloadForId !== undefined &&
          existingPayloadForId !== canonicalPayload
        ) {
          throw new Error(
            `Conflicting payload for already-acknowledged operation "${op.clientOperationId}".`,
          );
        }
      }

      const existingIdForSeq = idByExistingSequence.get(op.sequence);
      if (
        existingIdForSeq !== undefined &&
        existingIdForSeq !== op.clientOperationId
      ) {
        throw new Error(
          `Conflicting clientOperationId "${op.clientOperationId}" for already-acknowledged sequence (${op.sequence}) (existing: "${existingIdForSeq}").`,
        );
      }

      seenBatchIds.add(op.clientOperationId);
      seenBatchSequences.add(op.sequence);
      validatedEntries.push({
        clientOperationId: op.clientOperationId,
        sequence: op.sequence,
        canonicalPayload,
      });
    }

    // All validation passed — apply atomically
    this.clearAckTimer();
    this.clearRetryTimer();
    active.epoch++;
    this.resetInFlightState(active);

    for (const op of validatedEntries) {
      active.acknowledgedIds.set(op.clientOperationId, op.sequence);
      if (op.canonicalPayload !== undefined) {
        active.acknowledgedPayloads.set(
          op.clientOperationId,
          op.canonicalPayload,
        );
      }
      active.pendingIds.delete(op.clientOperationId);
    }

    if (seenBatchIds.size > 0) {
      active.outbox = active.outbox.filter((entry) => {
        if (seenBatchIds.has(entry.clientOperationId)) {
          if (!active.acknowledgedPayloads.has(entry.clientOperationId)) {
            active.acknowledgedPayloads.set(
              entry.clientOperationId,
              canonicalizeCommand(entry.operation),
            );
          }
          return false;
        }
        return true;
      });
    }

    if (active.outbox.length === 0) {
      this.clearBatchTimer();
    }

    active.lastKnownSequence = params.lastSequence;
    active.retryAttempt = 0;
    active.lastError = null;
    if (!active.locked) {
      active.status =
        active.outbox.length > 0 && !this.socket?.connected
          ? 'disconnected'
          : 'idle';
    }

    if (active.outbox.length > 0 && !active.locked && this.socket?.connected) {
      this.scheduleBatchFlush();
    }

    this.notifyState();
  }

  /**
   * Atomically hydrates persisted pending commands into the active round's
   * outbox in persisted FIFO order without triggering an automatic flush or
   * batch timer.
   *
   * Merge contract:
   * - Commands already present in `acknowledgedIds` or `outbox` with identical
   *   canonical payloads are skipped idempotently (conflicts reject).
   * - If `outbox` already contains unacknowledged in-memory commands, new
   *   persisted commands not yet in `outbox` are rejected because no total
   *   cross-source chronological order can be established safely.
   */
  hydratePendingCommands(
    context: DrawingRoundContext,
    commands: ReadonlyArray<CommittedDrawingCommand>,
  ): void {
    if (this.stopped) {
      throw new Error(
        'Cannot hydrate pending commands while DrawingSyncController is stopped.',
      );
    }
    if (
      !context ||
      typeof context.roomId !== 'string' ||
      context.roomId.trim().length === 0 ||
      typeof context.roundId !== 'string' ||
      context.roundId.trim().length === 0
    ) {
      throw new Error(
        'Hydrating pending commands requires non-empty roomId and roundId.',
      );
    }
    if (
      this.activeRoomId !== context.roomId ||
      this.activeRoundId !== context.roundId
    ) {
      throw new Error(
        'Hydration roomId/roundId does not match the active round context.',
      );
    }
    if (!Array.isArray(commands)) {
      throw new TypeError('Hydrated commands must be an array.');
    }

    const active = this.getActiveRound()!;
    const existingCanonicalById = new Map<string, string>();
    for (const entry of active.outbox) {
      existingCanonicalById.set(
        entry.clientOperationId,
        canonicalizeCommand(entry.operation),
      );
    }

    const batchCanonicalById = new Map<string, string>();
    const toInsert: OutboxEntry[] = [];

    for (const command of commands) {
      if (
        !command ||
        typeof command.clientOperationId !== 'string' ||
        command.clientOperationId.trim().length === 0
      ) {
        throw new Error(
          'Hydrated command requires a non-empty clientOperationId.',
        );
      }
      const parsedOp = drawingCommandOperationSchema.safeParse(
        command.operation,
      );
      if (!parsedOp.success) {
        throw new Error(
          `Invalid hydrated command payload for "${command.clientOperationId}".`,
        );
      }

      const canonical = canonicalizeCommand(parsedOp.data);
      const seenBatch = batchCanonicalById.get(command.clientOperationId);
      if (seenBatch !== undefined) {
        if (seenBatch !== canonical) {
          throw new Error(
            `Conflicting duplicate clientOperationId "${command.clientOperationId}" in hydrated commands.`,
          );
        }
        continue;
      }
      batchCanonicalById.set(command.clientOperationId, canonical);

      if (active.acknowledgedIds.has(command.clientOperationId)) {
        const ackedCanonical = active.acknowledgedPayloads.get(
          command.clientOperationId,
        );
        if (ackedCanonical !== undefined && ackedCanonical !== canonical) {
          throw new Error(
            `Conflicting payload for already-acknowledged command "${command.clientOperationId}".`,
          );
        }
        continue;
      }

      const existingCanonical = existingCanonicalById.get(
        command.clientOperationId,
      );
      if (existingCanonical !== undefined) {
        if (existingCanonical !== canonical) {
          throw new Error(
            `Conflicting payload for existing pending command "${command.clientOperationId}".`,
          );
        }
        continue;
      }

      toInsert.push({
        clientOperationId: command.clientOperationId,
        operation: parsedOp.data,
        status: 'pending',
      });
    }

    if (
      active.totalEnqueuedCount + toInsert.length >
      MAX_DRAWING_COMMANDS_PER_ROUND
    ) {
      throw new RangeError(
        'Hydrated commands exceed maximum drawing command limit for this round.',
      );
    }

    if (toInsert.length === 0) {
      return;
    }

    if (active.outbox.length > 0) {
      throw new Error(
        'Cannot merge unrepresented persisted commands into a non-empty outbox without a total chronological ordering.',
      );
    }

    for (const entry of toInsert) {
      active.pendingIds.add(entry.clientOperationId);
    }
    active.outbox = [...toInsert];
    active.totalEnqueuedCount += toInsert.length;
    this.notifyState();
  }

  enqueue(command: CommittedDrawingCommand): boolean {
    if (this.stopped) {
      return false;
    }
    const active = this.getActiveRound();
    if (!active || active.locked) {
      return false;
    }
    if (
      active.pendingIds.has(command.clientOperationId) ||
      active.acknowledgedIds.has(command.clientOperationId)
    ) {
      return false;
    }
    if (active.totalEnqueuedCount >= MAX_DRAWING_COMMANDS_PER_ROUND) {
      active.status = 'error';
      active.lastError =
        'Maximum drawing command limit reached for this round.';
      this.notifyState();
      return false;
    }

    active.pendingIds.add(command.clientOperationId);
    active.outbox.push({
      clientOperationId: command.clientOperationId,
      operation: command.operation,
      status: 'pending',
    });
    active.totalEnqueuedCount++;

    if (active.outbox.length >= MAX_DRAWING_BATCH_SIZE) {
      this.clearBatchTimer();
      this.flush();
    } else {
      this.scheduleBatchFlush();
    }

    this.notifyState();
    return true;
  }

  /**
   * Handles temporary socket disconnection by preserving all pending commands
   * and resetting in-flight markers so they can be retried on reconnect.
   */
  handleDisconnected(): void {
    this.clearAckTimer();
    this.clearRetryTimer();
    const active = this.getActiveRound();
    if (!active) {
      return;
    }
    active.epoch++;
    this.resetInFlightState(active);
    if (active.outbox.length > 0 && !active.locked) {
      active.status = 'disconnected';
    }
    this.notifyState();
  }

  flush(): boolean {
    if (this.stopped) {
      return false;
    }
    const active = this.getActiveRound();
    if (
      !active ||
      active.locked ||
      active.inFlightIds !== null ||
      active.outbox.length === 0
    ) {
      return false;
    }

    if (!this.socket || !this.socket.connected) {
      active.status = 'disconnected';
      this.notifyState();
      return false;
    }

    const batchItems = this.buildNextBatch(active);
    if (!batchItems) {
      return false;
    }

    const payloadCandidate: DrawingBatchPayload = {
      roomId: active.roomId,
      roundId: active.roundId,
      operations: batchItems,
    };

    const validatedPayload =
      drawingBatchPayloadSchema.safeParse(payloadCandidate);
    if (!validatedPayload.success) {
      active.status = 'error';
      active.lastError = 'Invalid drawing batch payload.';
      this.notifyState();
      return false;
    }

    this.clearBatchTimer();
    this.clearRetryTimer();

    const sentSocketEpoch = this.socketEpoch;
    const sentEpoch = active.epoch;
    const sentIds = new Set(batchItems.map((item) => item.clientOperationId));
    active.inFlightIds = sentIds;
    for (const entry of active.outbox) {
      if (sentIds.has(entry.clientOperationId)) {
        entry.status = 'inFlight';
      }
    }
    active.status = 'syncing';
    this.notifyState();

    this.ackTimer = setTimeout(() => {
      if (
        this.stopped ||
        this.socketEpoch !== sentSocketEpoch ||
        this.getActiveRound() !== active ||
        active.epoch !== sentEpoch
      ) {
        return;
      }
      this.handleTransientFailure(
        active,
        sentIds,
        'Drawing synchronization timed out.',
      );
    }, this.ackTimeoutMs);

    this.socket.emit(
      SOCKET_EVENTS.DRAWING_BATCH,
      validatedPayload.data,
      (response: SocketAck<DrawingBatchAck>) => {
        if (
          this.stopped ||
          this.socketEpoch !== sentSocketEpoch ||
          this.getActiveRound() !== active ||
          active.epoch !== sentEpoch
        ) {
          return;
        }
        if (active.inFlightIds !== sentIds) {
          return;
        }
        this.handleAckResponse(active, sentIds, response);
      },
    );

    return true;
  }

  private resetInFlightState(round: RoundOutboxState): void {
    round.inFlightIds = null;
    for (const entry of round.outbox) {
      if (entry.status === 'inFlight') {
        entry.status = 'pending';
      }
    }
  }

  private buildNextBatch(round: RoundOutboxState): DrawingBatchItem[] | null {
    const items: DrawingBatchItem[] = [];
    const maxCount = Math.min(MAX_DRAWING_BATCH_SIZE, round.outbox.length);

    for (let i = 0; i < maxCount; i++) {
      const entry = round.outbox[i]!;
      const candidateItem: DrawingBatchItem = {
        clientOperationId: entry.clientOperationId,
        operation: entry.operation,
      };
      const candidatePayload = {
        roomId: round.roomId,
        roundId: round.roundId,
        operations: [...items, candidateItem],
      };

      if (serializedByteLength(candidatePayload) > MAX_DRAWING_BATCH_BYTES) {
        if (items.length === 0) {
          round.status = 'error';
          round.lastError =
            'A drawing operation exceeds the maximum batch payload size.';
          this.notifyState();
          return null;
        }
        break;
      }

      items.push(candidateItem);
    }

    return items.length > 0 ? items : null;
  }

  private handleAckResponse(
    round: RoundOutboxState,
    sentIds: Set<string>,
    response: SocketAck<DrawingBatchAck>,
  ): void {
    this.clearAckTimer();
    round.inFlightIds = null;

    if (
      !response ||
      typeof response !== 'object' ||
      typeof response.ok !== 'boolean'
    ) {
      this.handleTransientFailure(
        round,
        sentIds,
        'Malformed drawing acknowledgement.',
      );
      return;
    }

    if (!response.ok) {
      this.resetInFlightState(round);
      const code = response.error?.code;
      const message =
        response.error?.message ?? 'Drawing synchronization failed.';

      if (code && PERMANENT_ERROR_CODES.has(code)) {
        if (code === 'CONFLICT') {
          round.locked = true;
          round.status = 'locked';
        } else {
          round.status = 'error';
        }
        round.lastError = message;
        this.clearBatchAndRetryTimers();
        this.notifyState();
        return;
      }

      this.handleTransientFailure(round, sentIds, message);
      return;
    }

    const parsedAck = drawingBatchAckSchema.safeParse(response.data);
    if (!parsedAck.success) {
      this.handleTransientFailure(
        round,
        sentIds,
        'Malformed drawing acknowledgement payload.',
      );
      return;
    }

    for (const acked of parsedAck.data.accepted) {
      if (
        !sentIds.has(acked.clientOperationId) &&
        !round.acknowledgedIds.has(acked.clientOperationId)
      ) {
        this.handleTransientFailure(
          round,
          sentIds,
          'Inconsistent acknowledgement operation ID.',
        );
        return;
      }
    }

    const ackedMap = new Map<string, number>();
    for (const acked of parsedAck.data.accepted) {
      ackedMap.set(acked.clientOperationId, acked.sequence);
      round.acknowledgedIds.set(acked.clientOperationId, acked.sequence);
      round.pendingIds.delete(acked.clientOperationId);
    }

    round.outbox = round.outbox.filter((entry) => {
      if (ackedMap.has(entry.clientOperationId)) {
        round.acknowledgedPayloads.set(
          entry.clientOperationId,
          canonicalizeCommand(entry.operation),
        );
        return false;
      }
      if (sentIds.has(entry.clientOperationId)) {
        entry.status = 'pending';
      }
      return true;
    });

    if (parsedAck.data.lastAcceptedSequence > round.lastKnownSequence) {
      round.lastKnownSequence = parsedAck.data.lastAcceptedSequence;
    }

    round.retryAttempt = 0;
    round.lastError = null;
    round.status = 'idle';
    this.notifyState();

    if (
      round.outbox.length > 0 &&
      this.socket?.connected &&
      !round.locked &&
      !this.stopped &&
      this.getActiveRound() === round
    ) {
      this.flush();
    }
  }

  private handleTransientFailure(
    round: RoundOutboxState,
    sentIds: Set<string>,
    message: string,
  ): void {
    this.clearAckTimer();
    round.inFlightIds = null;
    for (const entry of round.outbox) {
      if (sentIds.has(entry.clientOperationId)) {
        entry.status = 'pending';
      }
    }
    round.lastError = message;

    if (!this.socket || !this.socket.connected) {
      round.status = 'disconnected';
      this.notifyState();
      return;
    }

    round.status = 'error';
    const delay = Math.min(
      this.maxRetryDelayMs,
      this.baseRetryDelayMs * 2 ** round.retryAttempt,
    );
    round.retryAttempt++;
    this.clearRetryTimer();
    const retryEpoch = round.epoch;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (
        this.stopped ||
        this.getActiveRound() !== round ||
        round.epoch !== retryEpoch
      ) {
        return;
      }
      this.flush();
    }, delay);
    this.notifyState();
  }

  private scheduleBatchFlush(): void {
    if (this.batchTimer !== null || this.retryTimer !== null) {
      return;
    }
    this.batchTimer = setTimeout(() => {
      this.batchTimer = null;
      this.flush();
    }, this.batchDelayMs);
  }

  private startPeriodicSync(): void {
    if (this.periodicTimer !== null || this.syncIntervalMs <= 0) {
      return;
    }
    this.periodicTimer = setInterval(() => {
      const active = this.getActiveRound();
      if (active && active.outbox.length > 0 && active.inFlightIds === null) {
        this.flush();
      }
    }, this.syncIntervalMs);
  }

  private stopPeriodicSync(): void {
    if (this.periodicTimer !== null) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  private clearBatchTimer(): void {
    if (this.batchTimer !== null) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearAckTimer(): void {
    if (this.ackTimer !== null) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
  }

  private clearBatchAndRetryTimers(): void {
    this.clearBatchTimer();
    this.clearRetryTimer();
  }

  private clearTimers(): void {
    this.clearBatchAndRetryTimers();
    this.clearAckTimer();
  }

  /**
   * Cancels any active batch/retry/ack timers for the active round and reverts
   * in-flight entries back to pending without discarding unconfirmed commands
   * or detaching listeners/engine.
   */
  cancelPendingFlush(): void {
    this.clearTimers();
    const active = this.getActiveRound();
    if (!active) {
      return;
    }
    active.epoch++;
    this.resetInFlightState(active);
    active.retryAttempt = 0;
    active.lastError = null;
    if (!active.locked) {
      active.status =
        active.outbox.length > 0 && !this.socket?.connected
          ? 'disconnected'
          : 'idle';
    }
    this.notifyState();
  }

  /**
   * Deliberately reactivates a previously stopped controller while retaining
   * all preserved pending commands so they can be flushed.
   */
  resume(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    if (this.activeRoomId && this.activeRoundId) {
      this.startPeriodicSync();
    }
    this.notifyState();
  }

  /**
   * Stops active timers, unsubscribes listeners/engine, and reverts any in-flight
   * entries back to pending without silently erasing unacknowledged outbox commands.
   */
  stop(): void {
    this.stopped = true;
    this.socketEpoch++;
    this.clearTimers();
    this.stopPeriodicSync();
    this.detachEngine?.();
    this.detachEngine = null;
    for (const round of this.rounds.values()) {
      round.epoch++;
      this.cancelPendingSubmitTimer(round);
      this.resetInFlightState(round);
    }
    this.stateListeners.clear();
  }

  /**
   * Flushes pending outbox operations if possible and submits the active round
   * drawing (falling back to latest local engine operations when pending/unsynced).
   * Locks the controller and optional engine upon server acceptance.
   */
  submitRound(params?: {
    isBlank?: boolean;
    operations?: DrawingOperation[];
    engine?: DrawingEngine | null;
    reconcileSubmission?: (
      roomId: string,
      roundId: string,
    ) => Promise<RoundSubmittedPayload | null>;
  }): Promise<RoundSubmittedPayload> {
    const active = this.getActiveRound();
    if (!active) {
      return Promise.reject(
        new Error('Cannot submit drawing without an active round context.'),
      );
    }
    if (active.submissionConfirmed && active.confirmedSubmission) {
      if (
        this.activeRoomId === active.roomId &&
        this.activeRoundId === active.roundId
      ) {
        this.markLocked();
        params?.engine?.setReadOnly(true);
      }
      return Promise.resolve(active.confirmedSubmission);
    }
    if (active.pendingSubmit) {
      return active.pendingSubmit.promise;
    }
    const socket = this.socket;
    if (!socket || !socket.connected) {
      return Promise.reject(
        new Error('Socket is disconnected; cannot submit drawing.'),
      );
    }

    const { roomId, roundId } = active;
    if (active.outbox.length > 0 && !active.locked) {
      this.flush();
    }

    const fallbackOps =
      params?.operations ??
      (active.outbox.length > 0 && params?.engine
        ? [...params.engine.getOperations()]
        : undefined);

    const payload = roundSubmitPayloadSchema.parse({
      roomId,
      roundId,
      ...(params?.isBlank !== undefined ? { isBlank: params.isBlank } : {}),
      ...(fallbackOps !== undefined ? { operations: fallbackOps } : {}),
    });

    let resolveOuter!: (result: RoundSubmittedPayload) => void;
    let rejectOuter!: (error: Error) => void;
    const promise = new Promise<RoundSubmittedPayload>((resolve, reject) => {
      resolveOuter = resolve;
      rejectOuter = reject;
    });

    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanupPending = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (active.pendingSubmit?.promise === promise) {
        active.pendingSubmit = null;
      }
    };

    const resolveOnce = (result: RoundSubmittedPayload) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupPending();
      active.submissionConfirmed = true;
      active.confirmedSubmission = result;
      active.locked = true;
      active.status = 'locked';
      if (this.activeRoomId === roomId && this.activeRoundId === roundId) {
        this.clearBatchAndRetryTimers();
        params?.engine?.setReadOnly(true);
        this.notifyState();
      }
      resolveOuter(result);
    };

    const rejectOnce = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupPending();
      rejectOuter(error);
    };

    const cancelTimeout = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupPending();
    };

    active.pendingSubmit = {
      promise,
      resolve: resolveOnce,
      reject: rejectOnce,
      cancelTimeout,
    };

    timeoutId = setTimeout(() => {
      timeoutId = null;
      if (settled) {
        return;
      }
      if (active.submissionConfirmed && active.confirmedSubmission) {
        resolveOnce(active.confirmedSubmission);
        return;
      }
      if (params?.reconcileSubmission) {
        void params
          .reconcileSubmission(roomId, roundId)
          .then((reconciled) => {
            if (settled) {
              return;
            }
            if (reconciled) {
              resolveOnce(reconciled);
              return;
            }
            if (active.submissionConfirmed && active.confirmedSubmission) {
              resolveOnce(active.confirmedSubmission);
              return;
            }
            rejectOnce(
              new Error(
                this.socket?.connected
                  ? 'Submission confirmation is still pending. Please wait or try again.'
                  : 'Connection lost while submitting. Reconnecting will restore your round state.',
              ),
            );
          })
          .catch(() => {
            if (settled) {
              return;
            }
            if (active.submissionConfirmed && active.confirmedSubmission) {
              resolveOnce(active.confirmedSubmission);
              return;
            }
            rejectOnce(
              new Error(
                this.socket?.connected
                  ? 'Unable to confirm drawing submission right now. Please try again.'
                  : 'Connection lost while submitting. Reconnecting will restore your round state.',
              ),
            );
          });
        return;
      }
      rejectOnce(
        new Error(
          this.socket?.connected
            ? 'Submission confirmation is still pending. Waiting for server confirmation.'
            : 'Connection lost while submitting. Reconnecting will restore your round state.',
        ),
      );
    }, this.ackTimeoutMs);

    socket.emit(
      SOCKET_EVENTS.ROUND_SUBMIT,
      payload,
      (response: SocketAck<RoundSubmittedPayload>) => {
        if (settled) {
          return;
        }
        if (active.submissionConfirmed && active.confirmedSubmission) {
          resolveOnce(active.confirmedSubmission);
          return;
        }
        if (
          !response ||
          typeof response !== 'object' ||
          typeof response.ok !== 'boolean'
        ) {
          rejectOnce(new Error('Malformed round:submit acknowledgement.'));
          return;
        }
        if (!response.ok) {
          rejectOnce(
            new Error(response.error?.message ?? 'Unable to submit drawing.'),
          );
          return;
        }
        const parsed = roundSubmittedPayloadSchema.safeParse(response.data);
        if (!parsed.success) {
          rejectOnce(new Error('Malformed round:submit acknowledgement.'));
          return;
        }
        resolveOnce(parsed.data);
      },
    );

    return promise;
  }

  /**
   * Explicit lifecycle cleanup alias; preserves unacknowledged outbox commands.
   */
  destroy(): void {
    this.stop();
  }
}
