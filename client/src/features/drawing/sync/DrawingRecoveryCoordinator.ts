import {
  DRAWING_FLUSH_TIMEOUT_MS,
  drawingSyncResponseSchema,
  type DrawingSyncPayload,
  type DrawingSyncResponse,
} from '@draw-battle/shared';
import type {
  DrawingEngine,
  RestoredSnapshotState,
} from '../canvas/DrawingEngine';
import type { DraftOutboxStore } from './draftOutboxStore';
import type {
  DrawingSyncController,
  DrawingSyncState,
} from './DrawingSyncController';

export type DrawingRecoveryStatus =
  | 'idle'
  | 'loading_drafts'
  | 'syncing_initial'
  | 'restoring_initial'
  | 'reconciling'
  | 'flushing_pending'
  | 'syncing_final'
  | 'restoring_final'
  | 'verifying'
  | 'completed'
  | 'failed';

export type DraftRecoveryStatus = 'loaded' | 'none' | 'unavailable';

export interface DrawingRecoveryScope {
  readonly guestId: string;
  readonly roomId: string;
  readonly roundId: string;
}

export interface DrawingRecoveryTransport {
  syncDrawing(payload: DrawingSyncPayload): Promise<DrawingSyncResponse>;
  isConnected(): boolean;
}

export interface DrawingRecoveryCoordinatorDeps {
  readonly engine: DrawingEngine;
  readonly controller: DrawingSyncController;
  readonly draftStore: DraftOutboxStore;
  readonly transport: DrawingRecoveryTransport;
  readonly syncTimeoutMs?: number;
  readonly flushTimeoutMs?: number;
}

export interface DrawingRecoveryState {
  readonly status: DrawingRecoveryStatus;
  readonly scope: DrawingRecoveryScope | null;
  readonly isInteractionAllowed: boolean;
  readonly pendingCount: number;
  readonly lastSequence: number;
  readonly error: string | null;
  readonly retryable: boolean;
  readonly storageWarning: string | null;
  readonly draftRecoveryStatus: DraftRecoveryStatus | null;
}

export type DrawingRecoveryResult =
  | {
      readonly ok: true;
      readonly lastSequence: number;
      readonly draftRecoveryStatus: DraftRecoveryStatus;
      readonly reconciledCount: number;
      readonly flushedCount: number;
      readonly storageWarning: string | null;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly message: string;
      readonly retryable: boolean;
    };

class RecoveryStepError extends Error {
  readonly reason: string;
  readonly retryable: boolean;

  constructor(reason: string, message: string, retryable: boolean) {
    super(message);
    this.name = 'RecoveryStepError';
    this.reason = reason;
    this.retryable = retryable;
  }
}

function isSameScope(
  a: DrawingRecoveryScope | null,
  b: DrawingRecoveryScope | null,
): boolean {
  if (!a || !b) {
    return false;
  }
  return (
    a.guestId === b.guestId && a.roomId === b.roomId && a.roundId === b.roundId
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

interface RecoveryAttempt {
  readonly epoch: number;
  readonly scope: DrawingRecoveryScope;
  readonly abortController: AbortController;
  readonly cancelPromise: Promise<never>;
  cancelReason: string | null;
  cancelMessage: string | null;
  cancelRetryable: boolean | null;
  readonly triggerCancel: (
    reason: string,
    message: string,
    retryable: boolean,
  ) => void;
}

/**
 * Framework-independent coordinator for reconnect and browser-refresh drawing
 * state recovery, outbox reconciliation, and interaction gating.
 */
export class DrawingRecoveryCoordinator {
  private readonly engine: DrawingEngine;
  private readonly controller: DrawingSyncController;
  private readonly draftStore: DraftOutboxStore;
  private readonly transport: DrawingRecoveryTransport;
  private readonly syncTimeoutMs: number;
  private readonly flushTimeoutMs: number;

  private readonly stateListeners = new Set<
    (state: DrawingRecoveryState) => void
  >();

  private state: DrawingRecoveryState = {
    status: 'idle',
    scope: null,
    isInteractionAllowed: false,
    pendingCount: 0,
    lastSequence: -1,
    error: null,
    retryable: false,
    storageWarning: null,
    draftRecoveryStatus: null,
  };

  private recoveryEpoch = 0;
  private destroyed = false;
  private inFlightPromise: Promise<DrawingRecoveryResult> | null = null;
  private activeAttempt: RecoveryAttempt | null = null;
  private pendingCleanup: {
    scope: DrawingRecoveryScope;
    ids: string[];
  } | null = null;
  private cleanupAbortController: AbortController | null = null;

  constructor(deps: DrawingRecoveryCoordinatorDeps) {
    this.engine = deps.engine;
    this.controller = deps.controller;
    this.draftStore = deps.draftStore;
    this.transport = deps.transport;
    this.syncTimeoutMs = deps.syncTimeoutMs ?? DRAWING_FLUSH_TIMEOUT_MS;
    this.flushTimeoutMs = deps.flushTimeoutMs ?? DRAWING_FLUSH_TIMEOUT_MS;
  }

  getState(): DrawingRecoveryState {
    return { ...this.state };
  }

  subscribeState(listener: (state: DrawingRecoveryState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getState());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private setState(next: Partial<DrawingRecoveryState>): void {
    this.state = {
      ...this.state,
      ...next,
    };
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      listener(snapshot);
    }
  }

  cancel(
    reason = 'cancelled',
    message = 'Drawing recovery was cancelled.',
    retryable = true,
  ): void {
    this.recoveryEpoch++;
    this.inFlightPromise = null;
    this.cleanupAbortController?.abort();
    this.cleanupAbortController = null;
    const prevAttempt = this.activeAttempt;
    this.activeAttempt = null;
    prevAttempt?.triggerCancel(reason, message, retryable);
    if (!this.destroyed && this.state.status !== 'idle') {
      this.setState({
        status: reason === 'session_replaced' ? 'failed' : 'idle',
        isInteractionAllowed: false,
        error: reason === 'session_replaced' ? message : null,
        retryable: reason === 'session_replaced' ? false : retryable,
      });
    }
  }

  handleSessionReplaced(): void {
    this.controller.stop();
    this.cancel(
      'session_replaced',
      'This session is now active in another tab.',
      false,
    );
  }

  async retryPendingCleanup(): Promise<boolean> {
    if (this.destroyed) {
      return false;
    }
    const targetCleanup = this.pendingCleanup;
    if (!targetCleanup) {
      return true;
    }
    const { scope, ids } = targetCleanup;
    const startEpoch = this.recoveryEpoch;
    this.cleanupAbortController?.abort();
    const abortController = new AbortController();
    this.cleanupAbortController = abortController;

    const res = await this.draftStore.removeConfirmedCommands(scope, ids, {
      signal: abortController.signal,
    });

    if (this.cleanupAbortController === abortController) {
      this.cleanupAbortController = null;
    }

    if (
      this.destroyed ||
      this.recoveryEpoch !== startEpoch ||
      this.pendingCleanup !== targetCleanup ||
      !isSameScope(this.state.scope, scope)
    ) {
      return false;
    }

    if (res.ok) {
      this.pendingCleanup = null;
      this.setState({ storageWarning: null });
      return true;
    }
    this.setState({ storageWarning: res.message });
    return false;
  }

  destroy(): void {
    this.destroyed = true;
    this.cancel('destroyed', 'DrawingRecoveryCoordinator destroyed.', false);
    this.stateListeners.clear();
  }

  recover(scope: DrawingRecoveryScope): Promise<DrawingRecoveryResult> {
    if (this.destroyed) {
      return Promise.resolve({
        ok: false,
        reason: 'destroyed',
        message: 'DrawingRecoveryCoordinator is destroyed.',
        retryable: false,
      });
    }

    if (
      !scope ||
      !isNonEmptyString(scope.guestId) ||
      !isNonEmptyString(scope.roomId) ||
      !isNonEmptyString(scope.roundId)
    ) {
      const result: DrawingRecoveryResult = {
        ok: false,
        reason: 'validation_error',
        message: 'Recovery requires non-empty guestId, roomId, and roundId.',
        retryable: false,
      };
      this.setState({
        status: 'failed',
        isInteractionAllowed: false,
        error: result.message,
        retryable: false,
      });
      return Promise.resolve(result);
    }

    if (
      this.inFlightPromise &&
      this.activeAttempt &&
      isSameScope(this.activeAttempt.scope, scope)
    ) {
      return this.inFlightPromise;
    }

    // Cancel any previous different-scope recovery or pending cleanup retry
    this.cleanupAbortController?.abort();
    this.cleanupAbortController = null;
    if (!isSameScope(this.state.scope, scope)) {
      this.pendingCleanup = null;
    }
    const prevAttempt = this.activeAttempt;
    const myEpoch = ++this.recoveryEpoch;
    const abortController = new AbortController();
    let cancelled = false;
    let rejectCancel!: (error: RecoveryStepError) => void;
    const cancelPromise = new Promise<never>((_, reject) => {
      rejectCancel = reject;
    });
    // Prevent unhandled rejection if triggerCancel fires between awaits
    void cancelPromise.catch(() => undefined);

    const attempt: RecoveryAttempt = {
      epoch: myEpoch,
      scope: { ...scope },
      abortController,
      cancelPromise,
      cancelReason: null,
      cancelMessage: null,
      cancelRetryable: null,
      triggerCancel: (reason, message, retryable) => {
        if (cancelled) {
          return;
        }
        cancelled = true;
        attempt.cancelReason = reason;
        attempt.cancelMessage = message;
        attempt.cancelRetryable = retryable;
        abortController.abort();
        rejectCancel(new RecoveryStepError(reason, message, retryable));
      },
    };
    this.activeAttempt = attempt;
    prevAttempt?.triggerCancel(
      'superseded',
      'Recovery superseded by a new scope.',
      true,
    );

    const promise = this.executeRecovery(attempt).finally(() => {
      if (this.activeAttempt === attempt) {
        this.activeAttempt = null;
        this.inFlightPromise = null;
      }
    });
    this.inFlightPromise = promise;
    return promise;
  }

  private raceWithAttempt<T>(
    attempt: RecoveryAttempt,
    work: Promise<T>,
  ): Promise<T> {
    return Promise.race([work, attempt.cancelPromise]);
  }

  private async executeRecovery(
    attempt: RecoveryAttempt,
  ): Promise<DrawingRecoveryResult> {
    const { scope, epoch: myEpoch } = attempt;
    const isStale = (): boolean =>
      this.destroyed || this.recoveryEpoch !== myEpoch;

    const assertActive = (): void => {
      if (isStale()) {
        throw new RecoveryStepError(
          attempt.cancelReason ?? 'cancelled',
          attempt.cancelMessage ?? 'Recovery was cancelled or superseded.',
          attempt.cancelRetryable ?? true,
        );
      }
    };

    let storageWarning: string | null = null;
    let draftRecoveryStatus: DraftRecoveryStatus = 'none';

    try {
      assertActive();
      this.setState({
        status: 'loading_drafts',
        scope: { ...scope },
        isInteractionAllowed: false,
        error: null,
        retryable: false,
        storageWarning: null,
        draftRecoveryStatus: null,
      });

      // 1. Load persisted IndexedDB drafts for this exact scope
      const draftResult = await this.raceWithAttempt(
        attempt,
        this.draftStore.loadPendingCommands(scope),
      );
      assertActive();

      const loadedDrafts = draftResult.ok ? draftResult.commands : [];
      if (!draftResult.ok) {
        if (draftResult.reason === 'unavailable') {
          draftRecoveryStatus = 'unavailable';
          storageWarning = draftResult.message;
        } else {
          throw new RecoveryStepError(
            draftResult.reason,
            draftResult.message,
            draftResult.reason === 'open_failed' ||
              draftResult.reason === 'transaction_aborted',
          );
        }
      } else {
        draftRecoveryStatus = loadedDrafts.length > 0 ? 'loaded' : 'none';
      }

      // 2. Hydrate persisted commands without auto-flushing
      if (loadedDrafts.length > 0) {
        assertActive();
        this.controller.hydratePendingCommands(
          { roomId: scope.roomId, roundId: scope.roundId },
          loadedDrafts,
        );
      }

      // 3. Initial server drawing:sync
      assertActive();
      this.setState({
        status: 'syncing_initial',
        draftRecoveryStatus,
        storageWarning,
        pendingCount: this.controller.getState().pendingCount,
      });

      // Mandatory safety rule: if engine has unconfirmed local commands, always
      // request full canonical recovery from -1 rather than incremental delta.
      const initialRequestedSequence = this.engine.hasPendingLocalCommands()
        ? -1
        : this.engine.getCanonicalSequence();

      const initialResponse = await this.requestSyncWithTimeout(
        attempt,
        initialRequestedSequence,
      );
      assertActive();

      // 4. Restore initial canonical server state into DrawingEngine
      this.setState({ status: 'restoring_initial' });
      assertActive();
      const initialRestored = this.applySyncResponseToEngine(
        scope,
        initialResponse,
        initialRequestedSequence,
      );

      // 5. Reconcile controller outbox & sequence
      assertActive();
      this.setState({ status: 'reconciling' });
      this.controller.applyRestoredSnapshotState({
        roomId: scope.roomId,
        roundId: scope.roundId,
        lastSequence: initialRestored.lastSequence,
        knownAcceptedOperations: initialRestored.knownAcceptedOperations,
      });

      const reconciledIds = initialRestored.knownAcceptedOperations.map(
        (op) => op.clientOperationId,
      );
      let flushedCandidateIds: string[] = [];
      let finalLastSequence = initialRestored.lastSequence;

      // 6. Flush remaining unmatched pending commands FIFO if any exist
      if (this.controller.getState().pendingCount > 0) {
        flushedCandidateIds = this.controller
          .getPendingCommands()
          .map((cmd) => cmd.clientOperationId);

        assertActive();
        this.setState({
          status: 'flushing_pending',
          pendingCount: flushedCandidateIds.length,
          lastSequence: finalLastSequence,
        });

        await this.flushPendingCommands(attempt);
        assertActive();

        // 7. Second authoritative drawing:sync after flush
        this.setState({ status: 'syncing_final' });
        const finalRequestedSequence = this.engine.getCanonicalSequence();
        const finalResponse = await this.requestSyncWithTimeout(
          attempt,
          finalRequestedSequence,
        );
        assertActive();

        // 8. Restore final canonical state
        this.setState({ status: 'restoring_final' });
        assertActive();
        const finalRestored = this.applySyncResponseToEngine(
          scope,
          finalResponse,
          finalRequestedSequence,
        );
        finalLastSequence = finalRestored.lastSequence;

        assertActive();
        this.controller.applyRestoredSnapshotState({
          roomId: scope.roomId,
          roundId: scope.roundId,
          lastSequence: finalRestored.lastSequence,
          knownAcceptedOperations: finalRestored.knownAcceptedOperations,
        });
      }

      // 9. Verify recovery invariants
      assertActive();
      this.setState({ status: 'verifying' });
      const controllerState = this.controller.getState();
      if (
        this.engine.getCanonicalSequence() !== finalLastSequence ||
        this.engine.hasPendingLocalCommands() ||
        controllerState.lastKnownSequence !== finalLastSequence ||
        controllerState.pendingCount !== 0
      ) {
        throw new RecoveryStepError(
          'invariant_violation',
          'Recovered engine and sync controller states do not match canonical invariants.',
          true,
        );
      }

      // 10. Remove confirmed records from IndexedDB only after invariant verification
      const confirmedIds = Array.from(
        new Set([...reconciledIds, ...flushedCandidateIds]),
      );
      if (confirmedIds.length > 0 && draftRecoveryStatus !== 'unavailable') {
        assertActive();
        const cleanupRes = await this.raceWithAttempt(
          attempt,
          this.draftStore.removeConfirmedCommands(scope, confirmedIds, {
            signal: attempt.abortController.signal,
          }),
        );
        assertActive();
        if (!cleanupRes.ok) {
          this.pendingCleanup = { scope: { ...scope }, ids: confirmedIds };
          storageWarning = cleanupRes.message;
        } else {
          this.pendingCleanup = null;
        }
      }

      // 11. Complete and unlock drawing interaction
      assertActive();
      this.setState({
        status: 'completed',
        isInteractionAllowed: true,
        pendingCount: 0,
        lastSequence: finalLastSequence,
        error: null,
        retryable: false,
        storageWarning,
        draftRecoveryStatus,
      });

      return {
        ok: true,
        lastSequence: finalLastSequence,
        draftRecoveryStatus,
        reconciledCount: reconciledIds.length,
        flushedCount: flushedCandidateIds.length,
        storageWarning,
      };
    } catch (error) {
      const mapped =
        error instanceof RecoveryStepError
          ? error
          : new RecoveryStepError(
              'recovery_failed',
              error instanceof Error
                ? error.message
                : 'Drawing recovery failed.',
              true,
            );

      if (!isStale()) {
        this.setState({
          status: 'failed',
          isInteractionAllowed: false,
          pendingCount: this.controller.getState().pendingCount,
          lastSequence: this.engine.getCanonicalSequence(),
          error: mapped.message,
          retryable: mapped.retryable,
          storageWarning,
          draftRecoveryStatus,
        });
      }

      return {
        ok: false,
        reason: mapped.reason,
        message: mapped.message,
        retryable: mapped.retryable,
      };
    }
  }

  private applySyncResponseToEngine(
    scope: DrawingRecoveryScope,
    response: DrawingSyncResponse,
    requestedSequence: number,
  ): RestoredSnapshotState {
    if (response.mode === 'snapshot') {
      return this.engine.loadSnapshotState(
        response.snapshot,
        response.subsequentOperations,
      );
    }
    if (requestedSequence === -1) {
      return this.engine.loadColdStartDelta(response.operations, scope);
    }
    return this.engine.applyDeltaOperations(response.operations);
  }

  private async requestSyncWithTimeout(
    attempt: RecoveryAttempt,
    lastKnownSequence: number,
  ): Promise<DrawingSyncResponse> {
    if (!this.transport.isConnected()) {
      throw new RecoveryStepError(
        'disconnected',
        'Socket is disconnected; cannot synchronize drawing state.',
        true,
      );
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(
          new RecoveryStepError(
            'sync_timeout',
            'Drawing recovery sync request timed out.',
            true,
          ),
        );
      }, this.syncTimeoutMs);
    });

    try {
      const rawResponse = await Promise.race([
        this.transport.syncDrawing({
          roomId: attempt.scope.roomId,
          roundId: attempt.scope.roundId,
          lastKnownSequence,
        }),
        timeoutPromise,
        attempt.cancelPromise,
      ]);

      if (this.destroyed || this.recoveryEpoch !== attempt.epoch) {
        throw new RecoveryStepError(
          'cancelled',
          'Recovery was cancelled.',
          true,
        );
      }

      const parsed = drawingSyncResponseSchema.safeParse(rawResponse);
      if (!parsed.success) {
        throw new RecoveryStepError(
          'validation_error',
          'Invalid drawing:sync response payload.',
          false,
        );
      }
      if (
        parsed.data.roomId !== attempt.scope.roomId ||
        parsed.data.roundId !== attempt.scope.roundId
      ) {
        throw new RecoveryStepError(
          'validation_error',
          'drawing:sync response roomId/roundId does not match recovery scope.',
          false,
        );
      }
      return parsed.data;
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private async flushPendingCommands(attempt: RecoveryAttempt): Promise<void> {
    if (attempt.abortController.signal.aborted) {
      throw new RecoveryStepError(
        attempt.cancelReason ?? 'cancelled',
        attempt.cancelMessage ?? 'Recovery was cancelled before pending flush.',
        attempt.cancelRetryable ?? true,
      );
    }

    if (!this.transport.isConnected()) {
      throw new RecoveryStepError(
        'disconnected',
        'Socket disconnected before pending commands could be flushed.',
        true,
      );
    }

    const flushWork = new Promise<void>((resolve, reject) => {
      let settled = false;
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
      let unsubscribe: (() => void) | null = null;

      const onAbort = () => {
        if (settled) {
          return;
        }
        finish(
          new RecoveryStepError(
            attempt.cancelReason ?? 'cancelled',
            attempt.cancelMessage ??
              'Recovery was cancelled during pending flush.',
            attempt.cancelRetryable ?? true,
          ),
        );
        if (
          !this.destroyed &&
          attempt.cancelReason !== 'session_replaced' &&
          attempt.cancelReason !== 'destroyed'
        ) {
          this.controller.cancelPendingFlush();
        }
      };

      const finish = (error?: RecoveryStepError) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timeoutHandle !== null) {
          clearTimeout(timeoutHandle);
          timeoutHandle = null;
        }
        unsubscribe?.();
        attempt.abortController.signal.removeEventListener('abort', onAbort);
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };

      const checkState = (syncState: DrawingSyncState) => {
        if (
          this.destroyed ||
          this.recoveryEpoch !== attempt.epoch ||
          attempt.abortController.signal.aborted
        ) {
          onAbort();
          return;
        }
        if (syncState.status === 'locked') {
          finish(
            new RecoveryStepError(
              'locked',
              syncState.lastError ?? 'Round is locked for drawing.',
              false,
            ),
          );
          return;
        }
        if (syncState.status === 'disconnected') {
          finish(
            new RecoveryStepError(
              'disconnected',
              'Socket disconnected during pending command flush.',
              true,
            ),
          );
          return;
        }
        if (syncState.pendingCount === 0) {
          finish();
        }
      };

      timeoutHandle = setTimeout(() => {
        finish(
          new RecoveryStepError(
            'flush_timeout',
            'Timed out waiting for pending commands to flush.',
            true,
          ),
        );
      }, this.flushTimeoutMs);

      attempt.abortController.signal.addEventListener('abort', onAbort, {
        once: true,
      });

      // Subscribe BEFORE calling flush() so synchronous/fast acks cannot be missed
      unsubscribe = this.controller.subscribeState(checkState);

      if (!settled) {
        const started = this.controller.flush();
        const postFlushState = this.controller.getState();
        if (!started && postFlushState.pendingCount > 0) {
          if (postFlushState.status === 'error') {
            finish(
              new RecoveryStepError(
                'flush_rejected',
                postFlushState.lastError ?? 'Failed to flush pending commands.',
                false,
              ),
            );
          } else if (postFlushState.status === 'disconnected') {
            finish(
              new RecoveryStepError(
                'disconnected',
                'Socket disconnected during pending command flush.',
                true,
              ),
            );
          }
        }
      }
    });

    await this.raceWithAttempt(attempt, flushWork);
  }
}
