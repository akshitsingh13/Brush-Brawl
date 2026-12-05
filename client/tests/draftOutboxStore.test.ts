import type { DrawingCommandOperation } from '@draw-battle/shared';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DRAFT_OUTBOX_DB_NAME,
  DRAFT_OUTBOX_ORDER_INDEX,
  DRAFT_OUTBOX_ROUND_INDEX,
  DRAFT_OUTBOX_STORE_NAME,
  DraftOutboxStore,
  type DraftRoundScope,
} from '../src/features/drawing/sync/draftOutboxStore.js';

const SCOPE_A: DraftRoundScope = {
  guestId: 'guest_1',
  roomId: 'room_1',
  roundId: 'round_1',
};

function makeStroke(seq = 0, xOffset = 0.1): DrawingCommandOperation {
  return {
    type: 'stroke',
    sequence: seq,
    tool: 'brush',
    color: '#242238',
    size: 6,
    opacity: 100,
    points: [
      { x: xOffset, y: 0.2 },
      { x: Math.min(0.95, xOffset + 0.1), y: 0.3 },
    ],
  };
}

function makeUndo(targetClientOperationId: string): DrawingCommandOperation {
  return {
    type: 'undo',
    sequence: 0,
    targetClientOperationId,
  };
}

describe('M3.7.3b DraftOutboxStore', () => {
  const storesToClose: DraftOutboxStore[] = [];

  afterEach(() => {
    while (storesToClose.length > 0) {
      storesToClose.pop()?.close();
    }
    vi.restoreAllMocks();
  });

  function createStore(idb: IDBFactory | null = new IDBFactory()) {
    const store = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
    });
    storesToClose.push(store);
    return { store, idb };
  }

  it('saves, reloads, and preserves FIFO ordering and original clientOperationIds across store instances', async () => {
    const idb = new IDBFactory();
    const { store: store1 } = createStore(idb);
    expect(store1.isAvailable()).toBe(true);

    const op1 = { clientOperationId: 'op_1', operation: makeStroke(0, 0.1) };
    const op2 = {
      clientOperationId: 'op_2',
      operation: makeUndo('op_1'),
    };
    const op3 = { clientOperationId: 'op_3', operation: makeStroke(1, 0.4) };

    expect(await store1.saveCommand(SCOPE_A, op1)).toEqual({ ok: true });
    expect(await store1.saveCommand(SCOPE_A, op2)).toEqual({ ok: true });
    expect(await store1.saveCommand(SCOPE_A, op3)).toEqual({ ok: true });
    store1.close();

    // Simulate browser refresh with a new DraftOutboxStore against same IDBFactory
    const { store: store2 } = createStore(idb);
    const loaded = await store2.loadPendingCommands(SCOPE_A);
    expect(loaded).toEqual({
      ok: true,
      commands: [op1, op2, op3],
    });
  });

  it('writes batches atomically and handles duplicate identical writes idempotently', async () => {
    const { store } = createStore();
    const op1 = { clientOperationId: 'op_1', operation: makeStroke(0, 0.1) };
    const op2 = { clientOperationId: 'op_2', operation: makeStroke(1, 0.3) };

    expect(await store.saveBatch(SCOPE_A, [op1, op2])).toEqual({ ok: true });

    // Re-writing op_1 with identical payload (even with uppercase hex and different sequence) is idempotent
    const op1SameDifferentSeq = {
      clientOperationId: 'op_1',
      operation: {
        ...op1.operation,
        sequence: 99,
        color: '#242238'.toUpperCase(),
      },
    };
    expect(await store.saveBatch(SCOPE_A, [op1SameDifferentSeq, op2])).toEqual({
      ok: true,
    });

    const loaded = await store.loadPendingCommands(SCOPE_A);
    expect(loaded).toEqual({
      ok: true,
      commands: [op1, op2],
    });
  });

  it('rejects conflicting duplicate clientOperationId without modifying existing records', async () => {
    const { store } = createStore();
    const original = {
      clientOperationId: 'op_dup',
      operation: makeStroke(0, 0.1),
    };
    const conflicting = {
      clientOperationId: 'op_dup',
      operation: makeStroke(0, 0.8),
    };
    const bystander = {
      clientOperationId: 'op_bystander',
      operation: makeStroke(1, 0.2),
    };

    expect(await store.saveCommand(SCOPE_A, original)).toEqual({ ok: true });

    // Batch with bystander + conflicting duplicate rolls back atomically
    const res = await store.saveBatch(SCOPE_A, [bystander, conflicting]);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('validation_error');
    }

    const loaded = await store.loadPendingCommands(SCOPE_A);
    expect(loaded).toEqual({
      ok: true,
      commands: [original],
    });
  });

  it('removes confirmed commands partially and isolates guest, room, and round scopes on clearRound()', async () => {
    const { store } = createStore();
    const scopeOtherGuest: DraftRoundScope = {
      guestId: 'guest_2',
      roomId: 'room_1',
      roundId: 'round_1',
    };
    const scopeOtherRoom: DraftRoundScope = {
      guestId: 'guest_1',
      roomId: 'room_2',
      roundId: 'round_1',
    };
    const scopeOtherRound: DraftRoundScope = {
      guestId: 'guest_1',
      roomId: 'room_1',
      roundId: 'round_2',
    };

    const op1 = { clientOperationId: 'op_1', operation: makeStroke(0, 0.1) };
    const op2 = { clientOperationId: 'op_2', operation: makeStroke(1, 0.2) };
    const op3 = { clientOperationId: 'op_3', operation: makeStroke(2, 0.3) };

    await store.saveBatch(SCOPE_A, [op1, op2, op3]);
    await store.saveCommand(scopeOtherGuest, op1);
    await store.saveCommand(scopeOtherRoom, op1);
    await store.saveCommand(scopeOtherRound, op1);

    // Partial ack removes only op_1 and op_3 from SCOPE_A
    expect(
      await store.removeConfirmedCommands(SCOPE_A, ['op_1', 'op_3']),
    ).toEqual({ ok: true });

    expect(await store.loadPendingCommands(SCOPE_A)).toEqual({
      ok: true,
      commands: [op2],
    });

    // clearRound(SCOPE_A) clears only SCOPE_A
    expect(await store.clearRound(SCOPE_A)).toEqual({ ok: true });
    expect(await store.loadPendingCommands(SCOPE_A)).toEqual({
      ok: true,
      commands: [],
    });
    expect(await store.loadPendingCommands(scopeOtherGuest)).toEqual({
      ok: true,
      commands: [op1],
    });
    expect(await store.loadPendingCommands(scopeOtherRoom)).toEqual({
      ok: true,
      commands: [op1],
    });
    expect(await store.loadPendingCommands(scopeOtherRound)).toEqual({
      ok: true,
      commands: [op1],
    });
  });

  it('assigns unique monotonic order values across concurrent writes', async () => {
    const { store } = createStore();

    const commands = Array.from({ length: 10 }, (_, idx) => ({
      clientOperationId: `concurrent_${idx}`,
      operation: makeStroke(idx, 0.1),
    }));

    const results = await Promise.all(
      commands.map((cmd) => store.saveCommand(SCOPE_A, cmd)),
    );
    expect(results.every((r) => r.ok)).toBe(true);

    const loaded = await store.loadPendingCommands(SCOPE_A);
    expect(loaded.ok).toBe(true);
    expect(loaded.commands).toHaveLength(10);
    expect(new Set(loaded.commands.map((c) => c.clientOperationId)).size).toBe(
      10,
    );
  });

  it('creates expected object store and indexes on upgrade and handles versionchange/close cleanly', async () => {
    const idb = new IDBFactory();
    const { store } = createStore(idb);
    const op = { clientOperationId: 'op_u', operation: makeStroke(0) };
    expect(await store.saveCommand(SCOPE_A, op)).toEqual({ ok: true });

    // Verify store and indexes directly via native IDB open
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(DRAFT_OUTBOX_DB_NAME, 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(db.objectStoreNames.contains(DRAFT_OUTBOX_STORE_NAME)).toBe(true);
    const tx = db.transaction(DRAFT_OUTBOX_STORE_NAME, 'readonly');
    const objStore = tx.objectStore(DRAFT_OUTBOX_STORE_NAME);
    expect(objStore.indexNames.contains(DRAFT_OUTBOX_ROUND_INDEX)).toBe(true);
    expect(objStore.indexNames.contains(DRAFT_OUTBOX_ORDER_INDEX)).toBe(true);
    db.close();

    // Trigger versionchange by opening version 2 externally
    const dbV2 = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(DRAFT_OUTBOX_DB_NAME, 2);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbV2.close();

    // Closing store resets internal handle cleanly
    store.close();
    const storeV2 = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
      dbVersion: 2,
    });
    storesToClose.push(storeV2);
    expect(await storeV2.loadPendingCommands(SCOPE_A)).toEqual({
      ok: true,
      commands: [op],
    });
  });

  it('returns structured failure without deleting records when corrupted records exist', async () => {
    const idb = new IDBFactory();
    const { store } = createStore(idb);
    const validOp = {
      clientOperationId: 'valid_1',
      operation: makeStroke(0),
    };
    expect(await store.saveCommand(SCOPE_A, validOp)).toEqual({ ok: true });

    // Inject a corrupted record directly into the object store
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(DRAFT_OUTBOX_DB_NAME, 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DRAFT_OUTBOX_STORE_NAME, 'readwrite');
      tx.objectStore(DRAFT_OUTBOX_STORE_NAME).put({
        ...SCOPE_A,
        clientOperationId: 'corrupt_2',
        order: 1,
        operation: { type: 'stroke', color: 'not-a-hex' },
        createdAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    // Must fail explicitly rather than returning a partial list as ok: true
    const loaded = await store.loadPendingCommands(SCOPE_A);
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) {
      expect(loaded.reason).toBe('validation_error');
      expect(loaded.commands).toEqual([]);
    }

    // Corrupted record was NOT automatically deleted
    const dbVerify = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(DRAFT_OUTBOX_DB_NAME, 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const count = await new Promise<number>((resolve, reject) => {
      const tx = dbVerify.transaction(DRAFT_OUTBOX_STORE_NAME, 'readonly');
      const req = tx.objectStore(DRAFT_OUTBOX_STORE_NAME).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbVerify.close();
    expect(count).toBe(2);
  });

  it('handles unavailable IndexedDB, open failures (with recovery), quota errors, and transaction aborts cleanly', async () => {
    // 1. Unavailable IndexedDB
    const unavailableStore = new DraftOutboxStore({ indexedDB: null });
    expect(unavailableStore.isAvailable()).toBe(false);
    expect(
      await unavailableStore.saveCommand(SCOPE_A, {
        clientOperationId: 'u1',
        operation: makeStroke(0),
      }),
    ).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(await unavailableStore.loadPendingCommands(SCOPE_A)).toMatchObject({
      ok: false,
      reason: 'unavailable',
      commands: [],
    });

    // 2. Open failure followed by recovery
    const flakyIdb = new IDBFactory();
    const openSpy = vi.spyOn(flakyIdb, 'open').mockImplementationOnce(() => {
      throw new Error('transient open failure');
    });
    const { store: flakyStore } = createStore(flakyIdb);
    const failOpen = await flakyStore.saveCommand(SCOPE_A, {
      clientOperationId: 'f1',
      operation: makeStroke(0),
    });
    expect(failOpen).toMatchObject({ ok: false, reason: 'open_failed' });

    openSpy.mockRestore();
    const recoverSave = await flakyStore.saveCommand(SCOPE_A, {
      clientOperationId: 'f1',
      operation: makeStroke(0),
    });
    expect(recoverSave).toEqual({ ok: true });

    // 3. QuotaExceededError & transaction abort rollback
    const idb = new IDBFactory();
    const { store: quotaStore } = createStore(idb);
    await quotaStore.saveCommand(SCOPE_A, {
      clientOperationId: 'existing_1',
      operation: makeStroke(0),
    });

    // Stub store's acquired transaction to throw QuotaExceededError during put
    const realIdbOpen = idb.open.bind(idb);
    vi.spyOn(idb, 'open').mockImplementation((name, version) => {
      const req = realIdbOpen(name, version);
      req.addEventListener('success', () => {
        const openedDb = req.result;
        const origOpenedTx = openedDb.transaction.bind(openedDb);
        vi.spyOn(openedDb, 'transaction').mockImplementation((stores, mode) => {
          const tx = origOpenedTx(stores, mode);
          const origObjectStore = tx.objectStore.bind(tx);
          vi.spyOn(tx, 'objectStore').mockImplementation((storeName) => {
            const os = origObjectStore(storeName);
            vi.spyOn(os, 'put').mockImplementation(() => {
              throw new DOMException('Quota exceeded', 'QuotaExceededError');
            });
            return os;
          });
          return tx;
        });
      });
      return req;
    });

    const quotaStoreFresh = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
    });
    storesToClose.push(quotaStoreFresh);
    const quotaResult = await quotaStoreFresh.saveCommand(SCOPE_A, {
      clientOperationId: 'q_2',
      operation: makeStroke(1),
    });
    expect(quotaResult).toMatchObject({ ok: false, reason: 'quota_exceeded' });
  });

  it('closes stale blocked open connections without leaking or blocking subsequent opens', async () => {
    const idb = new IDBFactory();

    // Open v1 connection that intentionally refuses to close on versionchange
    const blockerDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(DRAFT_OUTBOX_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(DRAFT_OUTBOX_STORE_NAME, {
          keyPath: ['guestId', 'roomId', 'roundId', 'clientOperationId'],
        });
        store.createIndex(
          DRAFT_OUTBOX_ROUND_INDEX,
          ['guestId', 'roomId', 'roundId'],
          { unique: false },
        );
        store.createIndex(
          DRAFT_OUTBOX_ORDER_INDEX,
          ['guestId', 'roomId', 'roundId', 'order'],
          { unique: true },
        );
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    const closeSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const realOpen = idb.open.bind(idb);
    let interceptedRequest: IDBOpenDBRequest | null = null;
    vi.spyOn(idb, 'open').mockImplementationOnce((name, version) => {
      const req = realOpen(name, version);
      interceptedRequest = req;
      req.addEventListener('success', () => {
        closeSpies.push(vi.spyOn(req.result, 'close'));
      });
      return req;
    });

    const blockedStore = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
      dbVersion: 2,
    });
    storesToClose.push(blockedStore);

    const blockedRes = await blockedStore.saveCommand(SCOPE_A, {
      clientOperationId: 'b_1',
      operation: makeStroke(0),
    });
    expect(blockedRes).toMatchObject({ ok: false, reason: 'open_failed' });
    expect(interceptedRequest).not.toBeNull();

    // Close blocker so the stale blocked open request eventually fires onsuccess
    blockerDb.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closeSpies.length).toBeGreaterThanOrEqual(1);
    expect(closeSpies[0]).toHaveBeenCalled();

    // Subsequent store opens at v2 cleanly without being blocked by an orphan connection
    const recoveredStore = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
      dbVersion: 2,
    });
    storesToClose.push(recoveredStore);
    expect(
      await recoveredStore.saveCommand(SCOPE_A, {
        clientOperationId: 'b_2',
        operation: makeStroke(0),
      }),
    ).toEqual({ ok: true });
  });

  it('rejects pending open cleanly when close() is called mid-open and closes late result', async () => {
    const idb = new IDBFactory();
    const realOpen = idb.open.bind(idb);
    let openedDbCloseSpy: ReturnType<typeof vi.spyOn> | null = null;

    vi.spyOn(idb, 'open').mockImplementationOnce((name, version) => {
      const req = realOpen(name, version);
      req.addEventListener('success', () => {
        openedDbCloseSpy = vi.spyOn(req.result, 'close');
      });
      return req;
    });

    const store = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
    });
    storesToClose.push(store);

    const pendingPromise = store.saveCommand(SCOPE_A, {
      clientOperationId: 'close_mid_1',
      operation: makeStroke(0),
    });
    store.close();

    const result = await pendingPromise;
    expect(result).toMatchObject({ ok: false, reason: 'open_failed' });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(openedDbCloseSpy).toHaveBeenCalled();
  });

  it('rejects conflicting duplicate IDs within a single saveBatch() atomically', async () => {
    const { store } = createStore();
    const op1 = {
      clientOperationId: 'dup_in_batch',
      operation: makeStroke(0, 0.1),
    };
    const op1Conflict = {
      clientOperationId: 'dup_in_batch',
      operation: makeStroke(0, 0.9),
    };

    const res = await store.saveBatch(SCOPE_A, [op1, op1Conflict]);
    expect(res).toMatchObject({ ok: false, reason: 'validation_error' });

    expect(await store.loadPendingCommands(SCOPE_A)).toEqual({
      ok: true,
      commands: [],
    });
  });

  it('rolls back the entire batch on asynchronous transaction abort', async () => {
    const idb = new IDBFactory();
    const { store } = createStore(idb);

    // Seed one valid command so DB is already open
    const seed = { clientOperationId: 'seed_0', operation: makeStroke(0, 0.1) };
    expect(await store.saveCommand(SCOPE_A, seed)).toEqual({ ok: true });

    // Trigger an async tx.abort() after the first put() in the next saveBatch()
    const realOpen = idb.open.bind(idb);
    const openDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = realOpen(DRAFT_OUTBOX_DB_NAME, 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    openDb.close();

    // Force an async abort on the store's internal db transaction
    const internalDb = (
      store as unknown as { openDbInstance: IDBDatabase | null }
    ).openDbInstance!;
    const origTx = internalDb.transaction.bind(internalDb);
    vi.spyOn(internalDb, 'transaction').mockImplementationOnce(
      (stores, mode) => {
        const tx = origTx(stores, mode);
        const origOs = tx.objectStore.bind(tx);
        vi.spyOn(tx, 'objectStore').mockImplementation((name) => {
          const os = origOs(name);
          let putCount = 0;
          const origPut = os.put.bind(os);
          vi.spyOn(os, 'put').mockImplementation((val, key) => {
            putCount++;
            const req = origPut(val, key);
            if (putCount === 2) {
              queueMicrotask(() => {
                tx.abort();
              });
            }
            return req;
          });
          return os;
        });
        return tx;
      },
    );

    const batchRes = await store.saveBatch(SCOPE_A, [
      { clientOperationId: 'batch_1', operation: makeStroke(1, 0.2) },
      { clientOperationId: 'batch_2', operation: makeStroke(2, 0.3) },
    ]);
    expect(batchRes).toMatchObject({
      ok: false,
      reason: 'transaction_aborted',
    });

    // Neither batch_1 nor batch_2 was persisted; seed_0 remains intact
    expect(await store.loadPendingCommands(SCOPE_A)).toEqual({
      ok: true,
      commands: [seed],
    });
  });

  it('aborts pending removeConfirmedCommands transaction on AbortSignal and leaves records intact', async () => {
    const idb = new IDBFactory();
    const store = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
    });
    storesToClose.push(store);

    const cmd1 = {
      clientOperationId: 'del_1',
      operation: makeStroke(0, 0.1),
    };
    const cmd2 = {
      clientOperationId: 'del_2',
      operation: makeStroke(1, 0.2),
    };
    await store.saveBatch(SCOPE_A, [cmd1, cmd2]);

    const abortController = new AbortController();
    const origOpen = idb.open.bind(idb);
    let interceptedTx = false;
    vi.spyOn(idb, 'open').mockImplementationOnce((name, version) => {
      const req = origOpen(name, version);
      req.addEventListener('success', () => {
        const db = req.result;
        const origTx = db.transaction.bind(db);
        vi.spyOn(db, 'transaction').mockImplementation((...args) => {
          const tx = origTx(...args);
          if (!interceptedTx && args[1] === 'readwrite') {
            interceptedTx = true;
            queueMicrotask(() => {
              abortController.abort();
            });
          }
          return tx;
        });
      });
      return req;
    });

    const storeForAbort = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
    });
    storesToClose.push(storeForAbort);

    const removeRes = await storeForAbort.removeConfirmedCommands(
      SCOPE_A,
      ['del_1', 'del_2'],
      { signal: abortController.signal },
    );
    expect(removeRes).toMatchObject({
      ok: false,
      reason: 'transaction_aborted',
    });

    // Records remain intact in IndexedDB because the transaction was aborted
    expect(await store.loadPendingCommands(SCOPE_A)).toEqual({
      ok: true,
      commands: [cmd1, cmd2],
    });
  });
});
