import {
  DRAWING_SNAPSHOT_VERSION,
  SOCKET_EVENTS,
  type DrawingBatchAck,
  type DrawingBatchPayload,
  type DrawingCommandOperation,
  type DrawingOperation,
  type DrawingSnapshot,
  type DrawingSyncPayload,
  type DrawingSyncResponse,
  type SocketAck,
} from '@draw-battle/shared';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine.js';
import { DraftOutboxStore } from '../src/features/drawing/sync/draftOutboxStore.js';
import {
  DrawingRecoveryCoordinator,
  type DrawingRecoveryScope,
  type DrawingRecoveryTransport,
} from '../src/features/drawing/sync/DrawingRecoveryCoordinator.js';
import {
  DrawingSyncController,
  type DrawingSyncSocket,
} from '../src/features/drawing/sync/DrawingSyncController.js';

const SCOPE: DrawingRecoveryScope = {
  guestId: 'guest_1',
  roomId: 'room_1',
  roundId: 'round_1',
};

function makeStroke(seq = 0, xOffset = 0.1): DrawingOperation {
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

function createTrackingCanvas(cssWidth = 1200, cssHeight = 900) {
  let log: string[] = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(() => {
      log = [];
    }),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    drawImage: vi.fn((source: { getLog?: () => string[] }) => {
      if (typeof source?.getLog === 'function') {
        log.push(...source.getLog());
      }
    }),
    beginPath: vi.fn(),
    arc: vi.fn((x: number, y: number, r: number) => {
      log.push(`arc:${x.toFixed(1)},${y.toFixed(1)},${r.toFixed(1)}`);
    }),
    ellipse: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => {
      log.push(`moveTo:${x.toFixed(1)},${y.toFixed(1)}`);
    }),
    lineTo: vi.fn((x: number, y: number) => {
      log.push(`lineTo:${x.toFixed(1)},${y.toFixed(1)}`);
    }),
    quadraticCurveTo: vi.fn(),
    stroke: vi.fn(() => {
      log.push(`stroke:${ctx.strokeStyle}`);
    }),
    setLineDash: vi.fn(),
    getImageData: vi.fn(() => ({ log: [...log] }) as unknown as ImageData),
    putImageData: vi.fn((snap: ImageData) => {
      log = [...(snap as unknown as { log: string[] }).log];
    }),
    fillStyle: '#242238',
    strokeStyle: '#242238',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 6,
    lineCap: 'round',
    lineJoin: 'round',
    imageSmoothingEnabled: true,
  };
  const canvas = {
    width: cssWidth,
    height: cssHeight,
    clientWidth: cssWidth,
    clientHeight: cssHeight,
    getLog: () => [...log],
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({
      left: 0,
      top: 0,
      width: cssWidth,
      height: cssHeight,
    })),
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, ctx };
}

function createMockSocket(connected = true) {
  const emitted: Array<{
    event: string;
    payload: DrawingBatchPayload;
    ack?: (response: SocketAck<DrawingBatchAck>) => void;
  }> = [];

  const socket: DrawingSyncSocket & {
    connected: boolean;
    emitted: typeof emitted;
  } = {
    connected,
    emitted,
    emit: ((
      event: string,
      payload: DrawingBatchPayload,
      ack?: (response: SocketAck<DrawingBatchAck>) => void,
    ) => {
      if (event === SOCKET_EVENTS.DRAWING_BATCH) {
        emitted.push({ event, payload, ack });
      }
      return socket;
    }) as unknown as DrawingSyncSocket['emit'],
  };
  return socket;
}

function makeSnapshot(
  overrides: Partial<DrawingSnapshot> = {},
): DrawingSnapshot {
  return {
    version: DRAWING_SNAPSHOT_VERSION,
    roomId: SCOPE.roomId,
    roundId: SCOPE.roundId,
    guestId: SCOPE.guestId,
    lastSequence: -1,
    baseOperations: [],
    undoableOperations: [],
    redoOperations: [],
    createdAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

describe('M3.7.3c DrawingRecoveryCoordinator', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function setupHarness(
    options: {
      idb?: IDBFactory | null;
      connected?: boolean;
      syncImpl?: (payload: DrawingSyncPayload) => Promise<DrawingSyncResponse>;
      syncTimeoutMs?: number;
      flushTimeoutMs?: number;
    } = {},
  ) {
    const artwork = createTrackingCanvas();
    const preview = createTrackingCanvas();
    const display = createTrackingCanvas();
    let count = 0;
    vi.stubGlobal('document', {
      createElement: vi.fn(() => {
        count += 1;
        return count === 1 ? artwork.canvas : preview.canvas;
      }),
    });
    vi.stubGlobal('window', { devicePixelRatio: 1 });

    const surface = new CanvasSurface();
    const detachDisplay = surface.attach(display.canvas);
    const engine = new DrawingEngine({ surface });
    const socket = createMockSocket(options.connected ?? true);
    const controller = new DrawingSyncController({
      socket,
      roomId: SCOPE.roomId,
      roundId: SCOPE.roundId,
      batchDelayMs: 50,
      baseRetryDelayMs: 25,
      maxRetryDelayMs: 50,
      syncIntervalMs: 10_000,
    });
    const draftStore = new DraftOutboxStore({
      indexedDB: options.idb !== undefined ? options.idb : new IDBFactory(),
      keyRange: IDBKeyRange,
    });
    const syncCalls: DrawingSyncPayload[] = [];
    const transport: DrawingRecoveryTransport = {
      isConnected: () => socket.connected,
      syncDrawing:
        options.syncImpl ??
        (async (payload) => {
          syncCalls.push(payload);
          return {
            mode: 'delta',
            roomId: payload.roomId,
            roundId: payload.roundId,
            lastSequence: -1,
            operations: [],
          };
        }),
    };

    const coordinator = new DrawingRecoveryCoordinator({
      engine,
      controller,
      draftStore,
      transport,
      syncTimeoutMs: options.syncTimeoutMs ?? 500,
      flushTimeoutMs: options.flushTimeoutMs ?? 500,
    });

    cleanups.push(() => {
      coordinator.destroy();
      controller.stop();
      draftStore.close();
      detachDisplay();
      engine.destroy();
    });

    return {
      engine,
      controller,
      draftStore,
      socket,
      transport,
      syncCalls,
      coordinator,
    };
  }

  it('recovers cold-start delta from -1 and unlocks drawing interaction', async () => {
    const { engine, controller, coordinator, syncCalls } = setupHarness({
      syncImpl: async (payload) => {
        syncCalls.push(payload);
        return {
          mode: 'delta',
          roomId: SCOPE.roomId,
          roundId: SCOPE.roundId,
          lastSequence: 1,
          operations: [
            {
              clientOperationId: 'cold_0',
              sequence: 0,
              operation: makeStroke(0, 0.1),
            },
            {
              clientOperationId: 'cold_1',
              sequence: 1,
              operation: makeStroke(1, 0.3),
            },
          ],
        };
      },
    });

    const result = await coordinator.recover(SCOPE);
    expect(result).toEqual({
      ok: true,
      lastSequence: 1,
      draftRecoveryStatus: 'none',
      reconciledCount: 2,
      flushedCount: 0,
      storageWarning: null,
    });
    expect(syncCalls).toEqual([
      { roomId: SCOPE.roomId, roundId: SCOPE.roundId, lastKnownSequence: -1 },
    ]);
    expect(engine.getCanonicalSequence()).toBe(1);
    expect(controller.getState().lastKnownSequence).toBe(1);
    expect(coordinator.getState()).toMatchObject({
      status: 'completed',
      isInteractionAllowed: true,
      lastSequence: 1,
      pendingCount: 0,
    });
  });

  it('recovers snapshot + subsequent ops and incremental delta when engine is clean', async () => {
    let callNum = 0;
    const { engine, controller, coordinator, syncCalls } = setupHarness({
      syncImpl: async (payload) => {
        syncCalls.push(payload);
        callNum++;
        if (callNum === 1) {
          return {
            mode: 'snapshot',
            roomId: SCOPE.roomId,
            roundId: SCOPE.roundId,
            snapshot: makeSnapshot({
              lastSequence: 1,
              undoableOperations: [
                {
                  clientOperationId: 'snap_0',
                  sequence: 0,
                  operation: makeStroke(0, 0.1),
                },
                {
                  clientOperationId: 'snap_1',
                  sequence: 1,
                  operation: makeStroke(1, 0.2),
                },
              ],
            }),
            subsequentOperations: [
              {
                clientOperationId: 'sub_2',
                sequence: 2,
                operation: makeStroke(2, 0.3),
              },
            ],
          };
        }
        return {
          mode: 'delta',
          roomId: SCOPE.roomId,
          roundId: SCOPE.roundId,
          lastSequence: 3,
          operations: [
            {
              clientOperationId: 'delta_3',
              sequence: 3,
              operation: makeStroke(3, 0.4),
            },
          ],
        };
      },
    });

    const first = await coordinator.recover(SCOPE);
    expect(first).toMatchObject({ ok: true, lastSequence: 2 });
    expect(engine.getCanonicalSequence()).toBe(2);

    // Second recovery with clean engine requests incremental delta from 2
    const second = await coordinator.recover(SCOPE);
    expect(second).toMatchObject({ ok: true, lastSequence: 3 });
    expect(syncCalls[1]!.lastKnownSequence).toBe(2);
    expect(engine.getCanonicalSequence()).toBe(3);
    expect(controller.getState().lastKnownSequence).toBe(3);
  });

  it('forces full recovery from -1 when engine has local pending commands, reconciles lost ACK, flushes unmatched drafts FIFO, runs second sync, and cleans up IDB', async () => {
    const idb = new IDBFactory();
    const preStore = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
    });
    // Client had 2 persisted drafts: op_1 (lost ACK, already on server) and op_2 (unacked offline)
    await preStore.saveBatch(SCOPE, [
      {
        clientOperationId: 'op_1',
        operation: makeStroke(0, 0.2) as DrawingCommandOperation,
      },
      {
        clientOperationId: 'op_2',
        operation: makeStroke(1, 0.5) as DrawingCommandOperation,
      },
    ]);
    preStore.close();

    const serverStream: Array<{
      clientOperationId: string;
      sequence: number;
      operation: DrawingOperation;
    }> = [
      {
        clientOperationId: 'op_0',
        sequence: 0,
        operation: makeStroke(0, 0.1),
      },
      {
        clientOperationId: 'op_1',
        sequence: 1,
        operation: makeStroke(1, 0.2),
      },
    ];

    const { engine, controller, draftStore, socket, coordinator, syncCalls } =
      setupHarness({
        idb,
        syncImpl: async (payload) => {
          syncCalls.push(payload);
          if (payload.lastKnownSequence === -1) {
            return {
              mode: 'snapshot',
              roomId: SCOPE.roomId,
              roundId: SCOPE.roundId,
              snapshot: makeSnapshot({
                lastSequence: 1,
                undoableOperations: serverStream.slice(0, 2),
              }),
              subsequentOperations: serverStream.slice(2),
            };
          }
          return {
            mode: 'delta',
            roomId: SCOPE.roomId,
            roundId: SCOPE.roundId,
            lastSequence: serverStream[serverStream.length - 1]!.sequence,
            operations: serverStream.slice(payload.lastKnownSequence + 1),
          };
        },
      });

    // Simulate engine having an unconfirmed local stroke (even if sync returns 0 new remote ops)
    engine.beginStroke(1, 100, 100);
    engine.endStroke(1);
    expect(engine.hasPendingLocalCommands()).toBe(true);

    // Auto-ack flushed batch from controller (handle partial ack then retry if needed)
    let batchCount = 0;
    const origEmit = socket.emit.bind(socket);
    socket.emit = ((
      event: string,
      payload: DrawingBatchPayload,
      ack?: (res: SocketAck<DrawingBatchAck>) => void,
    ) => {
      const ret = origEmit(event, payload, ack);
      if (event === SOCKET_EVENTS.DRAWING_BATCH) {
        batchCount++;
        // Verify op_1 was reconciled and ONLY op_2 is flushed
        expect(payload.operations.map((o) => o.clientOperationId)).toEqual([
          'op_2',
        ]);
        serverStream.push({
          clientOperationId: 'op_2',
          sequence: 2,
          operation: makeStroke(2, 0.5),
        });
        queueMicrotask(() => {
          ack?.({
            ok: true,
            data: {
              lastAcceptedSequence: 2,
              accepted: [{ clientOperationId: 'op_2', sequence: 2 }],
            },
          });
        });
      }
      return ret;
    }) as unknown as DrawingSyncSocket['emit'];

    const result = await coordinator.recover(SCOPE);
    expect(result).toEqual({
      ok: true,
      lastSequence: 2,
      draftRecoveryStatus: 'loaded',
      reconciledCount: 2,
      flushedCount: 1,
      storageWarning: null,
    });
    expect(batchCount).toBe(1);
    // 1st sync forced -1 because hasPendingLocalCommands() was true; 2nd sync from 1
    expect(syncCalls.map((s) => s.lastKnownSequence)).toEqual([-1, 1]);
    expect(engine.getCanonicalSequence()).toBe(2);
    expect(engine.hasPendingLocalCommands()).toBe(false);
    expect(controller.getState().lastKnownSequence).toBe(2);
    expect(controller.getState().pendingCount).toBe(0);

    // IDB drafts were cleaned up after invariant verification
    expect(await draftStore.loadPendingCommands(SCOPE)).toEqual({
      ok: true,
      commands: [],
    });
  });

  it('continues server recovery with storageWarning when IndexedDB is unavailable', async () => {
    const { coordinator } = setupHarness({
      idb: null,
      syncImpl: async () => ({
        mode: 'delta',
        roomId: SCOPE.roomId,
        roundId: SCOPE.roundId,
        lastSequence: 0,
        operations: [
          {
            clientOperationId: 'srv_0',
            sequence: 0,
            operation: makeStroke(0),
          },
        ],
      }),
    });

    const result = await coordinator.recover(SCOPE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.draftRecoveryStatus).toBe('unavailable');
      expect(result.storageWarning).toMatch(/unavailable/i);
    }
    expect(coordinator.getState().isInteractionAllowed).toBe(true);
  });

  it('fails and keeps interaction gated when IndexedDB records are corrupted without deleting them', async () => {
    const idb = new IDBFactory();
    const { draftStore, coordinator } = setupHarness({ idb });

    // Seed valid record then inject corrupt record
    await draftStore.saveCommand(SCOPE, {
      clientOperationId: 'ok_1',
      operation: makeStroke(0) as DrawingCommandOperation,
    });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open('draw-battle-drafts', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('pending_commands', 'readwrite');
      tx.objectStore('pending_commands').put({
        ...SCOPE,
        clientOperationId: 'corrupt_1',
        order: 1,
        operation: { type: 'stroke', color: 'bad' },
        createdAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    const result = await coordinator.recover(SCOPE);
    expect(result).toMatchObject({
      ok: false,
      reason: 'validation_error',
      retryable: false,
    });
    expect(coordinator.getState().status).toBe('failed');
    expect(coordinator.getState().isInteractionAllowed).toBe(false);
  });

  it('deduplicates same-scope recover(), cancels stale async responses on scope change or session_replaced, and handles timeouts', async () => {
    let releaseFirstSync!: (res: DrawingSyncResponse) => void;
    let markFirstSyncEntered!: () => void;
    const firstSyncEntered = new Promise<void>((r) => {
      markFirstSyncEntered = r;
    });
    let syncCallCount = 0;

    const { coordinator, engine, controller } = setupHarness({
      syncTimeoutMs: 500,
      syncImpl: () => {
        syncCallCount++;
        return new Promise<DrawingSyncResponse>((resolve) => {
          if (syncCallCount === 1) {
            releaseFirstSync = resolve;
            markFirstSyncEntered();
          } else {
            resolve({
              mode: 'delta',
              roomId: SCOPE.roomId,
              roundId: 'round_2',
              lastSequence: 0,
              operations: [
                {
                  clientOperationId: 'r2_op0',
                  sequence: 0,
                  operation: makeStroke(0),
                },
              ],
            });
          }
        });
      },
    });

    // Deduplicated repeated call for same scope
    const p1 = coordinator.recover(SCOPE);
    const p2 = coordinator.recover(SCOPE);
    expect(p1).toBe(p2);
    await firstSyncEntered;
    expect(syncCallCount).toBe(1);

    // Supersede with a new round scope while first sync is still pending
    controller.setRoundContext({ roomId: SCOPE.roomId, roundId: 'round_2' });
    const pRound2 = coordinator.recover({ ...SCOPE, roundId: 'round_2' });

    // Stale response for round_1 resolves late — must NOT overwrite round_2
    releaseFirstSync({
      mode: 'delta',
      roomId: SCOPE.roomId,
      roundId: 'round_1',
      lastSequence: 0,
      operations: [
        {
          clientOperationId: 'r1_stale',
          sequence: 0,
          operation: makeStroke(0, 0.8),
        },
      ],
    });

    const [res1, res2] = await Promise.all([p1, pRound2]);
    expect(res1.ok).toBe(false);
    expect(res2.ok).toBe(true);
    expect(coordinator.getState().scope?.roundId).toBe('round_2');
    expect(engine.getCanonicalSequence()).toBe(0);

    // session_replaced cancels and stops controller
    coordinator.handleSessionReplaced();
    expect(coordinator.getState().status).toBe('failed');
    expect(coordinator.getState().isInteractionAllowed).toBe(false);
    expect(controller.flush()).toBe(false);
  });

  it('keeps interaction gated on sync timeout and supports retryPendingCleanup() when IDB deletion fails', async () => {
    const idb = new IDBFactory();
    const { draftStore, coordinator } = setupHarness({
      idb,
      syncTimeoutMs: 30,
      syncImpl: () => new Promise<DrawingSyncResponse>(() => undefined),
    });

    const timeoutRes = await coordinator.recover(SCOPE);
    expect(timeoutRes).toMatchObject({
      ok: false,
      reason: 'sync_timeout',
      retryable: true,
    });
    expect(coordinator.getState().status).toBe('failed');
    expect(coordinator.getState().isInteractionAllowed).toBe(false);

    // Test cleanup failure + retryPendingCleanup()
    const { coordinator: coord2, draftStore: store2 } = setupHarness({
      syncImpl: async () => ({
        mode: 'delta',
        roomId: SCOPE.roomId,
        roundId: SCOPE.roundId,
        lastSequence: 0,
        operations: [
          {
            clientOperationId: 'c_0',
            sequence: 0,
            operation: makeStroke(0),
          },
        ],
      }),
    });
    const removeSpy = vi
      .spyOn(store2, 'removeConfirmedCommands')
      .mockResolvedValueOnce({
        ok: false,
        reason: 'transaction_aborted',
        message: 'Cleanup failed transiently.',
      });

    const resWithWarn = await coord2.recover(SCOPE);
    expect(resWithWarn).toMatchObject({
      ok: true,
      storageWarning: 'Cleanup failed transiently.',
    });

    removeSpy.mockRestore();
    expect(await coord2.retryPendingCleanup()).toBe(true);
    expect(coord2.getState().storageWarning).toBeNull();
    void draftStore;
  });

  it('settles cancelled or superseded recovery promises promptly across hanging IDB load, pending flush, and hanging IDB cleanup', async () => {
    // 1. Hanging IDB loadPendingCommands() superseded by scope change
    const {
      coordinator: cLoad,
      draftStore: storeLoad,
      controller: ctrlLoad,
    } = setupHarness({
      syncImpl: async (payload) => ({
        mode: 'delta',
        roomId: payload.roomId,
        roundId: payload.roundId,
        lastSequence: 0,
        operations: [
          {
            clientOperationId: 'r2_op0',
            sequence: 0,
            operation: makeStroke(0),
          },
        ],
      }),
    });
    const loadSpy = vi
      .spyOn(storeLoad, 'loadPendingCommands')
      .mockImplementationOnce(() => new Promise(() => undefined));

    const hangingLoadPromise = cLoad.recover(SCOPE);
    ctrlLoad.setRoundContext({ roomId: SCOPE.roomId, roundId: 'round_2' });
    const round2Promise = cLoad.recover({ ...SCOPE, roundId: 'round_2' });

    const [loadCancelRes, round2Res] = await Promise.all([
      hangingLoadPromise,
      round2Promise,
    ]);
    expect(loadCancelRes).toMatchObject({ ok: false, reason: 'superseded' });
    expect(round2Res).toMatchObject({ ok: true, lastSequence: 0 });
    expect(cLoad.getState().scope?.roundId).toBe('round_2');
    loadSpy.mockRestore();

    // 2. Hanging flush cancelled cleanly
    const { coordinator: cFlush, controller: ctrlFlush } = setupHarness({
      flushTimeoutMs: 5_000,
    });
    ctrlFlush.enqueue({
      clientOperationId: 'pending_flush',
      operation: makeStroke(0) as DrawingCommandOperation,
    });
    const flushPromise = cFlush.recover(SCOPE);
    await new Promise((r) => setTimeout(r, 15));
    cFlush.cancel('manual_cancel', 'Cancelled during flush.');
    const flushCancelRes = await flushPromise;
    expect(flushCancelRes).toMatchObject({
      ok: false,
      reason: 'manual_cancel',
    });

    // 3. Hanging IDB cleanup cancelled promptly without mutating state afterward
    const { coordinator: cCleanup, draftStore: storeCleanup } = setupHarness({
      syncImpl: async (payload) => ({
        mode: 'delta',
        roomId: payload.roomId,
        roundId: payload.roundId,
        lastSequence: 0,
        operations: [
          {
            clientOperationId: 'c_0',
            sequence: 0,
            operation: makeStroke(0),
          },
        ],
      }),
    });
    vi.spyOn(storeCleanup, 'removeConfirmedCommands').mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    const cleanupPromise = cCleanup.recover(SCOPE);
    await new Promise((r) => setTimeout(r, 15));
    cCleanup.cancel('cleanup_cancel', 'Cancelled during IDB cleanup.');
    const cleanupCancelRes = await cleanupPromise;
    expect(cleanupCancelRes).toMatchObject({
      ok: false,
      reason: 'cleanup_cancel',
    });
    expect(cCleanup.getState().isInteractionAllowed).toBe(false);
  });

  it('aborts in-flight IndexedDB cleanup transaction on cancel and leaves unconfirmed records intact', async () => {
    const idb = new IDBFactory();
    const preStore = new DraftOutboxStore({
      indexedDB: idb,
      keyRange: IDBKeyRange,
    });
    const draft = {
      clientOperationId: 'draft_0',
      operation: makeStroke(0, 0.2) as DrawingCommandOperation,
    };
    await preStore.saveCommand(SCOPE, draft);
    preStore.close();

    const { coordinator, draftStore } = setupHarness({
      idb,
      syncImpl: async () => ({
        mode: 'delta',
        roomId: SCOPE.roomId,
        roundId: SCOPE.roundId,
        lastSequence: 0,
        operations: [
          {
            clientOperationId: 'draft_0',
            sequence: 0,
            operation: makeStroke(0, 0.2),
          },
        ],
      }),
    });

    let markRemoveStarted!: () => void;
    const removeStarted = new Promise<void>((r) => {
      markRemoveStarted = r;
    });
    const origRemove = draftStore.removeConfirmedCommands.bind(draftStore);
    vi.spyOn(draftStore, 'removeConfirmedCommands').mockImplementationOnce(
      (scope, ids, options) => {
        markRemoveStarted();
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            void origRemove(scope, ids, options).then(resolve);
          }, 50);
          options?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve({
                ok: false,
                reason: 'transaction_aborted',
                message: 'Draft cleanup was aborted.',
              });
            },
            { once: true },
          );
        });
      },
    );

    const recoverPromise = coordinator.recover(SCOPE);
    await removeStarted;
    coordinator.cancel('aborted_cleanup', 'Aborted during IDB cleanup.');
    const res = await recoverPromise;
    expect(res).toMatchObject({ ok: false, reason: 'aborted_cleanup' });

    // Wait past the original timer to verify deletion never executed
    await new Promise((r) => setTimeout(r, 70));
    expect(await draftStore.loadPendingCommands(SCOPE)).toEqual({
      ok: true,
      commands: [draft],
    });
  });

  it('cancels pending flush without scheduling further batches or retries, preserves outbox commands, and reconciles idempotently on later recovery', async () => {
    const serverStream: Array<{
      clientOperationId: string;
      sequence: number;
      operation: DrawingOperation;
    }> = [];

    const { coordinator, controller, socket } = setupHarness({
      flushTimeoutMs: 5_000,
      syncImpl: async (payload) => ({
        mode: 'delta',
        roomId: payload.roomId,
        roundId: payload.roundId,
        lastSequence:
          serverStream.length > 0
            ? serverStream[serverStream.length - 1]!.sequence
            : -1,
        operations: serverStream.slice(payload.lastKnownSequence + 1),
      }),
    });

    controller.enqueue({
      clientOperationId: 'flush_op_1',
      operation: makeStroke(0, 0.3) as DrawingCommandOperation,
    });
    controller.enqueue({
      clientOperationId: 'flush_op_2',
      operation: makeStroke(1, 0.5) as DrawingCommandOperation,
    });

    let emitCount = 0;
    const origEmit = socket.emit.bind(socket);
    let markFirstEmit!: () => void;
    const firstEmitSeen = new Promise<void>((r) => {
      markFirstEmit = r;
    });
    socket.emit = ((
      event: string,
      payload: DrawingBatchPayload,
      ack?: (res: SocketAck<DrawingBatchAck>) => void,
    ) => {
      const ret = origEmit(event, payload, ack);
      if (event === SOCKET_EVENTS.DRAWING_BATCH) {
        emitCount++;
        if (emitCount === 1) {
          markFirstEmit();
          // Do not ack yet — recovery will cancel while in-flight
        } else {
          // On subsequent recovery, ack all operations
          const accepted = payload.operations.map((op, idx) => {
            const seq = serverStream.length + idx;
            serverStream.push({
              clientOperationId: op.clientOperationId,
              sequence: seq,
              operation: { ...op.operation, sequence: seq },
            });
            return { clientOperationId: op.clientOperationId, sequence: seq };
          });
          queueMicrotask(() => {
            ack?.({
              ok: true,
              data: {
                lastAcceptedSequence:
                  serverStream[serverStream.length - 1]!.sequence,
                accepted,
              },
            });
          });
        }
      }
      return ret;
    }) as unknown as DrawingSyncSocket['emit'];

    const recoverPromise = coordinator.recover(SCOPE);
    await firstEmitSeen;
    expect(emitCount).toBe(1);

    // Cancel during pending flush
    coordinator.cancel('flush_cancelled', 'Cancelled during pending flush.');
    const cancelRes = await recoverPromise;
    expect(cancelRes).toMatchObject({ ok: false, reason: 'flush_cancelled' });

    // Wait past retry/batch/ack delays to confirm no retries or extra batches fire
    await new Promise((r) => setTimeout(r, 150));
    expect(emitCount).toBe(1);

    // Both unconfirmed commands and their original clientOperationIds are preserved
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['flush_op_1', 'flush_op_2']);

    // Simulate that the already-emitted batch was actually accepted by the server
    serverStream.push(
      {
        clientOperationId: 'flush_op_1',
        sequence: 0,
        operation: makeStroke(0, 0.3),
      },
      {
        clientOperationId: 'flush_op_2',
        sequence: 1,
        operation: makeStroke(1, 0.5),
      },
    );

    // Subsequent recovery reconciles the already-accepted commands idempotently
    const retryRes = await coordinator.recover(SCOPE);
    expect(retryRes).toMatchObject({
      ok: true,
      lastSequence: 1,
      reconciledCount: 2,
      flushedCount: 0,
    });
    expect(emitCount).toBe(1);
    expect(controller.getPendingCommands()).toEqual([]);
  });

  it('guards retryPendingCleanup against scope replacement and destroy', async () => {
    const { coordinator, draftStore, controller, engine } = setupHarness({
      syncImpl: async (payload) => ({
        mode: 'delta',
        roomId: payload.roomId,
        roundId: payload.roundId,
        lastSequence: 0,
        operations: [
          {
            clientOperationId: `op_${payload.roundId}`,
            sequence: 0,
            operation: makeStroke(0),
          },
        ],
      }),
    });

    const removeSpy = vi.spyOn(draftStore, 'removeConfirmedCommands');
    removeSpy.mockResolvedValueOnce({
      ok: false,
      reason: 'transaction_aborted',
      message: 'Initial cleanup failed.',
    });

    const firstRes = await coordinator.recover(SCOPE);
    expect(firstRes).toMatchObject({
      ok: true,
      storageWarning: 'Initial cleanup failed.',
    });

    // Start retryPendingCleanup(), keep it pending while scope changes to round_2
    let resolveOldRetry!: (res: { ok: true }) => void;
    removeSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOldRetry = resolve;
        }),
    );

    const retryPromise = coordinator.retryPendingCleanup();

    // New scope recovery fails its own cleanup with a distinct warning
    engine.loadColdStartDelta([], { ...SCOPE, roundId: 'round_2' });
    controller.setRoundContext({ roomId: SCOPE.roomId, roundId: 'round_2' });
    removeSpy.mockResolvedValueOnce({
      ok: false,
      reason: 'transaction_aborted',
      message: 'Round 2 cleanup failed.',
    });
    await coordinator.recover({ ...SCOPE, roundId: 'round_2' });
    expect(coordinator.getState().storageWarning).toBe(
      'Round 2 cleanup failed.',
    );

    // Old retry resolves late — must NOT overwrite round_2 storageWarning or pendingCleanup
    resolveOldRetry({ ok: true });
    expect(await retryPromise).toBe(false);
    expect(coordinator.getState().storageWarning).toBe(
      'Round 2 cleanup failed.',
    );

    // Destroy while retryPendingCleanup is pending
    let resolveDestroyRetry!: (res: { ok: true }) => void;
    removeSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDestroyRetry = resolve;
        }),
    );
    const destroyRetryPromise = coordinator.retryPendingCleanup();
    coordinator.destroy();
    resolveDestroyRetry({ ok: true });
    expect(await destroyRetryPromise).toBe(false);
  });

  it('M3.8: preserves pending commands and keeps interaction gated when server returns a corrupt snapshot', async () => {
    const idb = new IDBFactory();
    const pendingDraft = {
      clientOperationId: 'local_keep_1',
      operation: makeStroke(0, 0.25) as DrawingCommandOperation,
    };
    const localQueued = {
      clientOperationId: 'local_keep_2',
      operation: makeStroke(1, 0.55) as DrawingCommandOperation,
    };

    const { coordinator, controller, draftStore } = setupHarness({
      idb,
      syncImpl: async () =>
        ({
          mode: 'snapshot',
          roomId: SCOPE.roomId,
          roundId: SCOPE.roundId,
          snapshot: {
            ...makeSnapshot({ lastSequence: 0 }),
            version: 999,
          },
          subsequentOperations: [],
        }) as unknown as DrawingSyncResponse,
    });

    controller.enqueue(pendingDraft);
    controller.enqueue(localQueued);

    const res = await coordinator.recover(SCOPE);
    expect(res).toMatchObject({
      ok: false,
      reason: 'validation_error',
      retryable: false,
    });
    expect(coordinator.getState().status).toBe('failed');
    expect(coordinator.getState().isInteractionAllowed).toBe(false);
    expect(controller.getPendingCommands()).toEqual([
      pendingDraft,
      localQueued,
    ]);
    expect(await draftStore.loadPendingCommands(SCOPE)).toEqual({
      ok: true,
      commands: [],
    });
  });

  it('M3.8: preserves pending commands and keeps interaction gated when server returns a sequence gap', async () => {
    const local1 = {
      clientOperationId: 'gap_keep_1',
      operation: makeStroke(0, 0.15) as DrawingCommandOperation,
    };
    const local2 = {
      clientOperationId: 'gap_keep_2',
      operation: makeStroke(1, 0.45) as DrawingCommandOperation,
    };

    const { coordinator, controller, engine } = setupHarness({
      syncImpl: async () => ({
        mode: 'delta',
        roomId: SCOPE.roomId,
        roundId: SCOPE.roundId,
        lastSequence: 2,
        operations: [
          {
            clientOperationId: 'srv_gap_2',
            sequence: 2,
            operation: makeStroke(2, 0.7),
          },
        ],
      }),
    });

    controller.enqueue(local1);
    controller.enqueue(local2);

    const res = await coordinator.recover(SCOPE);
    expect(res.ok).toBe(false);
    expect(coordinator.getState().status).toBe('failed');
    expect(coordinator.getState().isInteractionAllowed).toBe(false);
    expect(engine.getCanonicalSequence()).toBe(-1);
    expect(controller.getPendingCommands()).toEqual([local1, local2]);
  });
});
