import {
  drawingCommandOperationSchema,
  type DrawingCommandOperation,
  type NormalizedPoint,
} from '@draw-battle/shared';
import type { CommittedDrawingCommand } from '../canvas/DrawingEngine';

export const DRAFT_OUTBOX_DB_NAME = 'draw-battle-drafts';
export const DRAFT_OUTBOX_DB_VERSION = 1;
export const DRAFT_OUTBOX_STORE_NAME = 'pending_commands';
export const DRAFT_OUTBOX_ROUND_INDEX = 'by_round';
export const DRAFT_OUTBOX_ORDER_INDEX = 'by_round_order';

export interface DraftRoundScope {
  readonly guestId: string;
  readonly roomId: string;
  readonly roundId: string;
}

export interface DraftOutboxRecord extends DraftRoundScope {
  readonly clientOperationId: string;
  readonly order: number;
  readonly operation: DrawingCommandOperation;
  readonly createdAt: number;
}

export type DraftStoreFailureReason =
  | 'unavailable'
  | 'open_failed'
  | 'quota_exceeded'
  | 'transaction_aborted'
  | 'validation_error';

export type DraftStoreWriteResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: DraftStoreFailureReason;
      readonly message: string;
    };

export type DraftStoreLoadResult =
  | {
      readonly ok: true;
      readonly commands: ReadonlyArray<CommittedDrawingCommand>;
    }
  | {
      readonly ok: false;
      readonly reason: DraftStoreFailureReason;
      readonly message: string;
      readonly commands: ReadonlyArray<CommittedDrawingCommand>;
    };

export interface DraftOutboxStoreOptions {
  readonly indexedDB?: IDBFactory | null;
  readonly keyRange?: typeof IDBKeyRange | null;
  readonly dbName?: string;
  readonly dbVersion?: number;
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

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateScope(scope: DraftRoundScope): string | null {
  if (
    !scope ||
    !isNonEmptyString(scope.guestId) ||
    !isNonEmptyString(scope.roomId) ||
    !isNonEmptyString(scope.roundId)
  ) {
    return 'Draft outbox scope requires non-empty guestId, roomId, and roundId.';
  }
  return null;
}

function classifyTransactionError(
  error: DOMException | Error | null | undefined,
): { reason: DraftStoreFailureReason; message: string } {
  if (error && error.name === 'QuotaExceededError') {
    return {
      reason: 'quota_exceeded',
      message:
        error.message || 'Browser storage quota exceeded for draft outbox.',
    };
  }
  return {
    reason: 'transaction_aborted',
    message: error?.message || 'IndexedDB draft outbox transaction aborted.',
  };
}

function resolveDefaultIndexedDB(): IDBFactory | null {
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

function resolveDefaultKeyRange(): typeof IDBKeyRange | null {
  try {
    return globalThis.IDBKeyRange ?? null;
  } catch {
    return null;
  }
}

/**
 * Standalone IndexedDB persistence layer for unacknowledged drawing commands,
 * isolated by (guestId, roomId, roundId, clientOperationId).
 */
export class DraftOutboxStore {
  private readonly idb: IDBFactory | null;
  private readonly keyRange: typeof IDBKeyRange | null;
  private readonly dbName: string;
  private readonly dbVersion: number;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private openDbInstance: IDBDatabase | null = null;
  private openEpoch = 0;
  private pendingOpenReject: ((error: Error) => void) | null = null;

  constructor(options: DraftOutboxStoreOptions = {}) {
    this.idb =
      options.indexedDB !== undefined
        ? options.indexedDB
        : resolveDefaultIndexedDB();
    this.keyRange =
      options.keyRange !== undefined
        ? options.keyRange
        : resolveDefaultKeyRange();
    this.dbName = options.dbName ?? DRAFT_OUTBOX_DB_NAME;
    this.dbVersion = options.dbVersion ?? DRAFT_OUTBOX_DB_VERSION;
  }

  isAvailable(): boolean {
    return (
      this.idb !== null &&
      typeof this.idb.open === 'function' &&
      this.keyRange !== null
    );
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (!this.idb || typeof this.idb.open !== 'function') {
      return Promise.reject(new Error('IndexedDB is unavailable.'));
    }
    if (this.dbPromise) {
      return this.dbPromise;
    }

    const attemptEpoch = this.openEpoch;
    let settledSynchronously = false;
    let requestInvalidated = false;
    const isStale = () => requestInvalidated || this.openEpoch !== attemptEpoch;

    const promise = new Promise<IDBDatabase>((resolve, reject) => {
      const rejectOnce = (error: Error) => {
        if (this.pendingOpenReject === rejectOnce) {
          this.pendingOpenReject = null;
        }
        reject(error);
      };
      this.pendingOpenReject = rejectOnce;

      let request: IDBOpenDBRequest;
      try {
        request = this.idb!.open(this.dbName, this.dbVersion);
      } catch (error) {
        settledSynchronously = true;
        requestInvalidated = true;
        this.dbPromise = null;
        rejectOnce(
          error instanceof Error ? error : new Error('Failed to open database'),
        );
        return;
      }

      request.onupgradeneeded = () => {
        const db = request.result;
        const tx = request.transaction;
        const store = db.objectStoreNames.contains(DRAFT_OUTBOX_STORE_NAME)
          ? tx!.objectStore(DRAFT_OUTBOX_STORE_NAME)
          : db.createObjectStore(DRAFT_OUTBOX_STORE_NAME, {
              keyPath: ['guestId', 'roomId', 'roundId', 'clientOperationId'],
            });

        if (!store.indexNames.contains(DRAFT_OUTBOX_ROUND_INDEX)) {
          store.createIndex(
            DRAFT_OUTBOX_ROUND_INDEX,
            ['guestId', 'roomId', 'roundId'],
            { unique: false },
          );
        }
        if (!store.indexNames.contains(DRAFT_OUTBOX_ORDER_INDEX)) {
          store.createIndex(
            DRAFT_OUTBOX_ORDER_INDEX,
            ['guestId', 'roomId', 'roundId', 'order'],
            { unique: true },
          );
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        if (isStale()) {
          db.close();
          rejectOnce(
            new Error(
              'IndexedDB draft outbox open request was closed or superseded.',
            ),
          );
          return;
        }
        if (this.pendingOpenReject === rejectOnce) {
          this.pendingOpenReject = null;
        }
        this.openDbInstance = db;
        db.onversionchange = () => {
          db.close();
          if (this.openDbInstance === db) {
            this.openDbInstance = null;
          }
          if (this.dbPromise === promise) {
            this.dbPromise = null;
          }
        };
        db.onclose = () => {
          if (this.openDbInstance === db) {
            this.openDbInstance = null;
          }
          if (this.dbPromise === promise) {
            this.dbPromise = null;
          }
        };
        resolve(db);
      };

      request.onerror = () => {
        requestInvalidated = true;
        if (this.dbPromise === promise) {
          this.dbPromise = null;
        }
        rejectOnce(
          request.error ?? new Error('Failed to open IndexedDB draft outbox.'),
        );
      };

      request.onblocked = () => {
        requestInvalidated = true;
        if (this.dbPromise === promise) {
          this.dbPromise = null;
        }
        rejectOnce(
          new Error('IndexedDB draft outbox open request was blocked.'),
        );
      };
    });

    if (!settledSynchronously && !isStale()) {
      this.dbPromise = promise;
    }
    return promise;
  }

  private async acquireDatabase(): Promise<
    | { ok: true; db: IDBDatabase }
    | { ok: false; reason: DraftStoreFailureReason; message: string }
  > {
    if (!this.isAvailable()) {
      return {
        ok: false,
        reason: 'unavailable',
        message: 'IndexedDB is unavailable in this environment.',
      };
    }

    try {
      const db = await this.openDatabase();
      return { ok: true, db };
    } catch (error) {
      return {
        ok: false,
        reason: 'open_failed',
        message:
          error instanceof Error
            ? error.message
            : 'Failed to open IndexedDB draft outbox.',
      };
    }
  }

  async saveCommand(
    scope: DraftRoundScope,
    command: CommittedDrawingCommand,
  ): Promise<DraftStoreWriteResult> {
    return this.saveBatch(scope, [command]);
  }

  async saveBatch(
    scope: DraftRoundScope,
    commands: ReadonlyArray<CommittedDrawingCommand>,
  ): Promise<DraftStoreWriteResult> {
    const scopeError = validateScope(scope);
    if (scopeError) {
      return { ok: false, reason: 'validation_error', message: scopeError };
    }

    if (!Array.isArray(commands)) {
      return {
        ok: false,
        reason: 'validation_error',
        message: 'commands must be an array.',
      };
    }

    const dedupedCommands: Array<{
      clientOperationId: string;
      operation: DrawingCommandOperation;
      canonical: string;
    }> = [];
    const batchCanonicalById = new Map<string, string>();

    for (const command of commands) {
      if (!command || !isNonEmptyString(command.clientOperationId)) {
        return {
          ok: false,
          reason: 'validation_error',
          message: 'Every command requires a non-empty clientOperationId.',
        };
      }
      const parsedOp = drawingCommandOperationSchema.safeParse(
        command.operation,
      );
      if (!parsedOp.success) {
        return {
          ok: false,
          reason: 'validation_error',
          message: `Invalid drawing command payload for "${command.clientOperationId}".`,
        };
      }

      const canonical = canonicalizeCommand(parsedOp.data);
      const existingBatchCanonical = batchCanonicalById.get(
        command.clientOperationId,
      );
      if (existingBatchCanonical !== undefined) {
        if (existingBatchCanonical !== canonical) {
          return {
            ok: false,
            reason: 'validation_error',
            message: `Conflicting duplicate clientOperationId "${command.clientOperationId}" in batch.`,
          };
        }
        continue;
      }

      batchCanonicalById.set(command.clientOperationId, canonical);
      dedupedCommands.push({
        clientOperationId: command.clientOperationId,
        operation: parsedOp.data,
        canonical,
      });
    }

    if (dedupedCommands.length === 0) {
      return { ok: true };
    }

    const acquired = await this.acquireDatabase();
    if (!acquired.ok) {
      return acquired;
    }

    return new Promise<DraftStoreWriteResult>((resolve) => {
      let settled = false;
      const finish = (result: DraftStoreWriteResult) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      let tx: IDBTransaction;
      try {
        tx = acquired.db.transaction(DRAFT_OUTBOX_STORE_NAME, 'readwrite');
      } catch (error) {
        finish({
          ok: false,
          ...classifyTransactionError(
            error instanceof Error ? error : undefined,
          ),
        });
        return;
      }

      const store = tx.objectStore(DRAFT_OUTBOX_STORE_NAME);
      const orderIndex = store.index(DRAFT_OUTBOX_ORDER_INDEX);
      let explicitFailure: DraftStoreWriteResult | null = null;

      tx.oncomplete = () => {
        finish(explicitFailure ?? { ok: true });
      };
      tx.onabort = () => {
        finish(
          explicitFailure ?? {
            ok: false,
            ...classifyTransactionError(tx.error),
          },
        );
      };
      tx.onerror = () => {
        finish(
          explicitFailure ?? {
            ok: false,
            ...classifyTransactionError(tx.error),
          },
        );
      };

      const existingRecords = new Map<string, DraftOutboxRecord | undefined>();
      let checksRemaining = dedupedCommands.length;

      const writeMissingCommands = () => {
        const toInsert = dedupedCommands.filter(
          (item) => !existingRecords.has(item.clientOperationId),
        );
        if (toInsert.length === 0) {
          return;
        }

        const range = this.keyRange!.bound(
          [scope.guestId, scope.roomId, scope.roundId, 0],
          [scope.guestId, scope.roomId, scope.roundId, Number.MAX_SAFE_INTEGER],
        );
        const cursorReq = orderIndex.openCursor(range, 'prev');
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          const maxOrder = cursor
            ? (cursor.value as DraftOutboxRecord).order
            : -1;
          const now = Date.now();

          try {
            for (let i = 0; i < toInsert.length; i++) {
              const item = toInsert[i]!;
              const record: DraftOutboxRecord = {
                guestId: scope.guestId,
                roomId: scope.roomId,
                roundId: scope.roundId,
                clientOperationId: item.clientOperationId,
                order: maxOrder + 1 + i,
                operation: item.operation,
                createdAt: now,
              };
              const putReq = store.put(record);
              putReq.onerror = () => {
                explicitFailure = {
                  ok: false,
                  ...classifyTransactionError(putReq.error),
                };
                try {
                  tx.abort();
                } catch {
                  // Ignore if transaction already aborting
                }
              };
            }
          } catch (error) {
            explicitFailure = {
              ok: false,
              ...classifyTransactionError(
                error instanceof Error ? error : undefined,
              ),
            };
            try {
              tx.abort();
            } catch {
              // Ignore if transaction already aborting
            }
          }
        };
        cursorReq.onerror = () => {
          explicitFailure = {
            ok: false,
            ...classifyTransactionError(cursorReq.error),
          };
          try {
            tx.abort();
          } catch {
            // Ignore if transaction already aborting
          }
        };
      };

      for (const item of dedupedCommands) {
        const key = [
          scope.guestId,
          scope.roomId,
          scope.roundId,
          item.clientOperationId,
        ];
        const getReq = store.get(key);
        getReq.onsuccess = () => {
          const existing = getReq.result as DraftOutboxRecord | undefined;
          if (existing !== undefined) {
            const parsedExisting = drawingCommandOperationSchema.safeParse(
              existing.operation,
            );
            if (
              !parsedExisting.success ||
              canonicalizeCommand(parsedExisting.data) !== item.canonical
            ) {
              explicitFailure = {
                ok: false,
                reason: 'validation_error',
                message: `Conflicting payload for existing clientOperationId "${item.clientOperationId}".`,
              };
              try {
                tx.abort();
              } catch {
                // Ignore if transaction already aborting
              }
              return;
            }
            existingRecords.set(item.clientOperationId, existing);
          }

          checksRemaining--;
          if (checksRemaining === 0 && !explicitFailure) {
            writeMissingCommands();
          }
        };
        getReq.onerror = () => {
          explicitFailure = {
            ok: false,
            ...classifyTransactionError(getReq.error),
          };
          try {
            tx.abort();
          } catch {
            // Ignore if transaction already aborting
          }
        };
      }
    });
  }

  async loadPendingCommands(
    scope: DraftRoundScope,
  ): Promise<DraftStoreLoadResult> {
    const scopeError = validateScope(scope);
    if (scopeError) {
      return {
        ok: false,
        reason: 'validation_error',
        message: scopeError,
        commands: [],
      };
    }

    const acquired = await this.acquireDatabase();
    if (!acquired.ok) {
      return { ...acquired, commands: [] };
    }

    return new Promise<DraftStoreLoadResult>((resolve) => {
      let settled = false;
      const finish = (result: DraftStoreLoadResult) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      let tx: IDBTransaction;
      try {
        tx = acquired.db.transaction(DRAFT_OUTBOX_STORE_NAME, 'readonly');
      } catch (error) {
        finish({
          ok: false,
          ...classifyTransactionError(
            error instanceof Error ? error : undefined,
          ),
          commands: [],
        });
        return;
      }

      const store = tx.objectStore(DRAFT_OUTBOX_STORE_NAME);
      const roundIndex = store.index(DRAFT_OUTBOX_ROUND_INDEX);
      const range = this.keyRange!.only([
        scope.guestId,
        scope.roomId,
        scope.roundId,
      ]);
      let pendingSuccess: DraftStoreLoadResult | null = null;
      const req = roundIndex.getAll(range);

      req.onsuccess = () => {
        const rawRecords = Array.isArray(req.result) ? req.result : [];
        const validatedRecords: DraftOutboxRecord[] = [];
        const seenIds = new Set<string>();
        const seenOrders = new Set<number>();

        for (const raw of rawRecords) {
          if (!raw || typeof raw !== 'object') {
            finish({
              ok: false,
              reason: 'validation_error',
              message: 'Corrupted draft outbox record encountered.',
              commands: [],
            });
            return;
          }
          const candidate = raw as Partial<DraftOutboxRecord>;
          if (
            candidate.guestId !== scope.guestId ||
            candidate.roomId !== scope.roomId ||
            candidate.roundId !== scope.roundId ||
            !isNonEmptyString(candidate.clientOperationId) ||
            typeof candidate.order !== 'number' ||
            !Number.isInteger(candidate.order) ||
            candidate.order < 0
          ) {
            finish({
              ok: false,
              reason: 'validation_error',
              message: 'Corrupted draft outbox record metadata encountered.',
              commands: [],
            });
            return;
          }
          if (
            seenIds.has(candidate.clientOperationId) ||
            seenOrders.has(candidate.order)
          ) {
            finish({
              ok: false,
              reason: 'validation_error',
              message: 'Corrupted duplicate draft outbox order or ID.',
              commands: [],
            });
            return;
          }

          const parsedOp = drawingCommandOperationSchema.safeParse(
            candidate.operation,
          );
          if (!parsedOp.success) {
            finish({
              ok: false,
              reason: 'validation_error',
              message: `Corrupted drawing command payload for "${candidate.clientOperationId}".`,
              commands: [],
            });
            return;
          }

          seenIds.add(candidate.clientOperationId);
          seenOrders.add(candidate.order);
          validatedRecords.push({
            guestId: candidate.guestId,
            roomId: candidate.roomId,
            roundId: candidate.roundId,
            clientOperationId: candidate.clientOperationId,
            order: candidate.order,
            operation: parsedOp.data,
            createdAt:
              typeof candidate.createdAt === 'number' ? candidate.createdAt : 0,
          });
        }

        validatedRecords.sort((a, b) => a.order - b.order);
        pendingSuccess = {
          ok: true,
          commands: validatedRecords.map((record) => ({
            clientOperationId: record.clientOperationId,
            operation: record.operation,
          })),
        };
      };

      req.onerror = () => {
        finish({
          ok: false,
          ...classifyTransactionError(req.error),
          commands: [],
        });
      };

      tx.oncomplete = () => {
        if (pendingSuccess) {
          finish(pendingSuccess);
        } else {
          finish({
            ok: false,
            reason: 'transaction_aborted',
            message: 'Draft outbox read transaction completed without result.',
            commands: [],
          });
        }
      };

      tx.onerror = () => {
        finish({
          ok: false,
          ...classifyTransactionError(tx.error),
          commands: [],
        });
      };

      tx.onabort = () => {
        finish({
          ok: false,
          ...classifyTransactionError(tx.error),
          commands: [],
        });
      };
    });
  }

  async removeConfirmedCommands(
    scope: DraftRoundScope,
    clientOperationIds: ReadonlyArray<string>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<DraftStoreWriteResult> {
    const scopeError = validateScope(scope);
    if (scopeError) {
      return { ok: false, reason: 'validation_error', message: scopeError };
    }

    if (options?.signal?.aborted) {
      return {
        ok: false,
        reason: 'transaction_aborted',
        message: 'Draft cleanup was aborted.',
      };
    }

    const validIds = Array.from(
      new Set(clientOperationIds.filter((id) => isNonEmptyString(id))),
    );
    if (validIds.length === 0) {
      return { ok: true };
    }

    const acquired = await this.acquireDatabase();
    if (!acquired.ok) {
      return acquired;
    }

    if (options?.signal?.aborted) {
      return {
        ok: false,
        reason: 'transaction_aborted',
        message: 'Draft cleanup was aborted.',
      };
    }

    return new Promise<DraftStoreWriteResult>((resolve) => {
      let settled = false;
      let tx: IDBTransaction | null = null;

      const onAbort = () => {
        try {
          tx?.abort();
        } catch {
          // Transaction may already be completed or aborted
        }
        finish({
          ok: false,
          reason: 'transaction_aborted',
          message: 'Draft cleanup was aborted.',
        });
      };

      const finish = (result: DraftStoreWriteResult) => {
        if (!settled) {
          settled = true;
          options?.signal?.removeEventListener('abort', onAbort);
          resolve(result);
        }
      };

      try {
        tx = acquired.db.transaction(DRAFT_OUTBOX_STORE_NAME, 'readwrite');
      } catch (error) {
        finish({
          ok: false,
          ...classifyTransactionError(
            error instanceof Error ? error : undefined,
          ),
        });
        return;
      }

      if (options?.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      const store = tx.objectStore(DRAFT_OUTBOX_STORE_NAME);

      tx.oncomplete = () => finish({ ok: true });
      tx.onabort = () =>
        finish({ ok: false, ...classifyTransactionError(tx?.error ?? null) });
      tx.onerror = () =>
        finish({ ok: false, ...classifyTransactionError(tx?.error ?? null) });

      for (const id of validIds) {
        store.delete([scope.guestId, scope.roomId, scope.roundId, id]);
      }
    });
  }

  async clearRound(scope: DraftRoundScope): Promise<DraftStoreWriteResult> {
    const scopeError = validateScope(scope);
    if (scopeError) {
      return { ok: false, reason: 'validation_error', message: scopeError };
    }

    const acquired = await this.acquireDatabase();
    if (!acquired.ok) {
      return acquired;
    }

    return new Promise<DraftStoreWriteResult>((resolve) => {
      let settled = false;
      const finish = (result: DraftStoreWriteResult) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      let tx: IDBTransaction;
      try {
        tx = acquired.db.transaction(DRAFT_OUTBOX_STORE_NAME, 'readwrite');
      } catch (error) {
        finish({
          ok: false,
          ...classifyTransactionError(
            error instanceof Error ? error : undefined,
          ),
        });
        return;
      }

      const store = tx.objectStore(DRAFT_OUTBOX_STORE_NAME);
      const roundIndex = store.index(DRAFT_OUTBOX_ROUND_INDEX);
      const range = this.keyRange!.only([
        scope.guestId,
        scope.roomId,
        scope.roundId,
      ]);

      tx.oncomplete = () => finish({ ok: true });
      tx.onabort = () =>
        finish({ ok: false, ...classifyTransactionError(tx.error) });
      tx.onerror = () =>
        finish({ ok: false, ...classifyTransactionError(tx.error) });

      const cursorReq = roundIndex.openCursor(range);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) {
          return;
        }
        cursor.delete();
        cursor.continue();
      };
    });
  }

  close(): void {
    this.openEpoch++;
    if (this.pendingOpenReject) {
      const rejectPending = this.pendingOpenReject;
      this.pendingOpenReject = null;
      rejectPending(
        new Error('DraftOutboxStore closed while opening database.'),
      );
    }
    if (this.openDbInstance) {
      this.openDbInstance.close();
      this.openDbInstance = null;
    }
    this.dbPromise = null;
  }
}
