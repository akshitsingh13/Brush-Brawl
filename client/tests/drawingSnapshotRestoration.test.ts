import {
  DEFAULT_HISTORY_LIMIT,
  DRAWING_SNAPSHOT_VERSION,
  type DrawingOperation,
  type DrawingSnapshot,
  type StoredCommandEntry,
  type StoredDrawableEntry,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import {
  DrawingEngine,
  type CommittedDrawingCommand,
} from '../src/features/drawing/canvas/DrawingEngine.js';
import { HistoryManager } from '../src/features/drawing/canvas/HistoryManager.js';

interface MockPixelImageData {
  readonly log: string[];
}

function createTrackingMockContext() {
  let log: string[] = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(() => {
      log = [];
    }),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      log.push(
        `fillRect:${ctx.fillStyle}:${ctx.globalAlpha}:${x},${y},${w},${h}`,
      );
    }),
    strokeRect: vi.fn((x: number, y: number, w: number, h: number) => {
      log.push(
        `strokeRect:${ctx.strokeStyle}:${ctx.lineWidth}:${ctx.globalAlpha}:${x},${y},${w},${h}`,
      );
    }),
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
    fill: vi.fn(() => {
      log.push(
        `fill:${ctx.fillStyle}:${ctx.globalAlpha}:${ctx.globalCompositeOperation}`,
      );
    }),
    moveTo: vi.fn((x: number, y: number) => {
      log.push(`moveTo:${x.toFixed(1)},${y.toFixed(1)}`);
    }),
    lineTo: vi.fn((x: number, y: number) => {
      log.push(`lineTo:${x.toFixed(1)},${y.toFixed(1)}`);
    }),
    quadraticCurveTo: vi.fn((cx: number, cy: number, x: number, y: number) => {
      log.push(
        `quad:${cx.toFixed(1)},${cy.toFixed(1)}->${x.toFixed(1)},${y.toFixed(1)}`,
      );
    }),
    stroke: vi.fn(() => {
      log.push(
        `stroke:${ctx.strokeStyle}:${ctx.lineWidth}:${ctx.globalAlpha}:${ctx.globalCompositeOperation}`,
      );
    }),
    setLineDash: vi.fn(),
    getImageData: vi.fn(() => ({ log: [...log] }) as unknown as ImageData),
    putImageData: vi.fn((snap: ImageData) => {
      log = [...(snap as unknown as MockPixelImageData).log];
    }),
    getLog: () => [...log],
    fillStyle: '#242238',
    strokeStyle: '#242238',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 6,
    lineCap: 'round',
    lineJoin: 'round',
    imageSmoothingEnabled: true,
  };
  return ctx;
}

function createMockCanvas(cssWidth = 1200, cssHeight = 900) {
  const ctx = createTrackingMockContext();
  const canvas = {
    width: cssWidth,
    height: cssHeight,
    clientWidth: cssWidth,
    clientHeight: cssHeight,
    getLog: () => ctx.getLog(),
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({
      left: 0,
      top: 0,
      width: cssWidth,
      height: cssHeight,
    })),
  };
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    ctx,
  };
}

function setupEngine(historyLimit = DEFAULT_HISTORY_LIMIT) {
  const artwork = createMockCanvas(1200, 900);
  const preview = createMockCanvas(1200, 900);
  const display = createMockCanvas(1200, 900);

  let count = 0;
  vi.stubGlobal('document', {
    createElement: vi.fn(() => {
      count += 1;
      return count === 1 ? artwork.canvas : preview.canvas;
    }),
  });
  vi.stubGlobal('window', { devicePixelRatio: 1 });

  const surface = new CanvasSurface();
  const detach = surface.attach(display.canvas);
  const engine = new DrawingEngine({ surface, historyLimit });

  return { artwork, preview, display, surface, engine, detach };
}

function makeStrokeOp(
  sequence: number,
  xOffset = 0.1,
  color = '#242238',
): DrawingOperation {
  return {
    type: 'stroke',
    sequence,
    tool: 'brush',
    color,
    size: 6,
    opacity: 100,
    points: [
      { x: xOffset, y: 0.2 },
      { x: Math.min(0.95, xOffset + 0.1), y: 0.3 },
    ],
  };
}

function makeShapeOp(sequence: number): DrawingOperation {
  return {
    type: 'shape',
    sequence,
    tool: 'rectangle',
    color: '#ef4444',
    size: 6,
    opacity: 100,
    shapeMode: 'outline',
    shapeThickness: 4,
    start: { x: 0.2, y: 0.2 },
    end: { x: 0.5, y: 0.5 },
  };
}

function makeClearOp(sequence: number): DrawingOperation {
  return {
    type: 'clear',
    sequence,
  };
}

function makeDrawableEntry(
  clientOperationId: string,
  sequence: number,
  operation: DrawingOperation,
): StoredDrawableEntry {
  return { clientOperationId, sequence, operation };
}

function makeSnapshot(
  overrides: Partial<DrawingSnapshot> = {},
): DrawingSnapshot {
  return {
    version: DRAWING_SNAPSHOT_VERSION,
    roomId: 'room_1',
    roundId: 'round_1',
    guestId: 'guest_1',
    lastSequence: -1,
    baseOperations: [],
    undoableOperations: [],
    redoOperations: [],
    createdAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

describe('M3.7.2b DrawingEngine.loadSnapshotState()', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores a base-only snapshot without undo/redo history or command emissions', () => {
    const { artwork, engine, detach } = setupEngine();
    const emitted: CommittedDrawingCommand[] = [];
    engine.subscribeCommands((cmd) => emitted.push(cmd));

    const baseEntries = [
      makeDrawableEntry('base_1', 0, makeStrokeOp(0, 0.1)),
      makeDrawableEntry('base_2', 1, makeShapeOp(1)),
    ];

    const result = engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 1,
        baseOperations: baseEntries,
      }),
    );

    expect(result).toMatchObject({
      lastSequence: 1,
      baseCount: 2,
      undoableCount: 0,
      redoCount: 0,
      knownAcceptedOperations: [
        {
          clientOperationId: 'base_1',
          sequence: 0,
          operation: baseEntries[0]!.operation,
        },
        {
          clientOperationId: 'base_2',
          sequence: 1,
          operation: baseEntries[1]!.operation,
        },
      ],
    });
    expect(emitted).toHaveLength(0);
    expect(engine.canUndo()).toBe(false);
    expect(engine.canRedo()).toBe(false);
    expect(engine.getOperations()).toHaveLength(2);
    expect(artwork.ctx.getLog().length).toBeGreaterThan(0);

    // Next local stroke gets sequence 2
    engine.beginStroke(1, 100, 100);
    engine.endStroke(1);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.operation.sequence).toBe(2);

    detach();
    engine.destroy();
  });

  it('restores undoable and redoable operations with exact stack-pop order and original clientOperationId', () => {
    const { artwork, engine, detach } = setupEngine();
    const emitted: CommittedDrawingCommand[] = [];
    engine.subscribeCommands((cmd) => emitted.push(cmd));

    const base1 = makeDrawableEntry('op_base', 0, makeStrokeOp(0, 0.05));
    const undo1 = makeDrawableEntry('op_u1', 1, makeStrokeOp(1, 0.2));
    const undo2 = makeDrawableEntry('op_u2', 2, makeShapeOp(2));
    // redoOperations are in stack-pop order: op_r2 is top (next to redo), op_r1 is deeper
    const redo1 = makeDrawableEntry(
      'op_r1',
      3,
      makeStrokeOp(3, 0.5, '#10b981'),
    );
    const redo2 = makeDrawableEntry(
      'op_r2',
      4,
      makeStrokeOp(4, 0.7, '#3b82f6'),
    );

    const result = engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 4,
        baseOperations: [base1],
        undoableOperations: [undo1, undo2],
        redoOperations: [redo1, redo2],
      }),
    );

    expect(result).toMatchObject({
      lastSequence: 4,
      baseCount: 1,
      undoableCount: 2,
      redoCount: 2,
      knownAcceptedOperations: [
        { clientOperationId: 'op_base', sequence: 0 },
        { clientOperationId: 'op_u1', sequence: 1 },
        { clientOperationId: 'op_u2', sequence: 2 },
        { clientOperationId: 'op_r1', sequence: 3 },
        { clientOperationId: 'op_r2', sequence: 4 },
      ],
    });
    expect(emitted).toHaveLength(0);
    expect(engine.getHistoryCounts()).toEqual({ undo: 2, redo: 2 });

    // Current visible artwork has base1 + undo1 + undo2 (NOT redo1/redo2)
    const logAtRestore = artwork.ctx.getLog();
    expect(logAtRestore.some((entry) => entry.includes('#10b981'))).toBe(false);
    expect(logAtRestore.some((entry) => entry.includes('#3b82f6'))).toBe(false);

    // Redo pops top of redoOperations (op_r2 first, then op_r1)
    expect(engine.redo()).toBe(true);
    expect(emitted[0]!.operation).toEqual({
      type: 'redo',
      sequence: 0,
      targetClientOperationId: 'op_r2',
    });
    expect(artwork.ctx.getLog().some((e) => e.includes('#3b82f6'))).toBe(true);
    expect(artwork.ctx.getLog().some((e) => e.includes('#10b981'))).toBe(false);

    expect(engine.redo()).toBe(true);
    expect(emitted[1]!.operation).toEqual({
      type: 'redo',
      sequence: 0,
      targetClientOperationId: 'op_r1',
    });
    expect(artwork.ctx.getLog().some((e) => e.includes('#10b981'))).toBe(true);
    expect(engine.redo()).toBe(false);

    // Undo pops op_r1, op_r2, op_u2, op_u1 in reverse order, leaving base1 intact
    expect(engine.undo()).toBe(true);
    expect(emitted[2]!.operation).toEqual({
      type: 'undo',
      sequence: 0,
      targetClientOperationId: 'op_r1',
    });
    expect(engine.undo()).toBe(true);
    expect(emitted[3]!.operation).toEqual({
      type: 'undo',
      sequence: 0,
      targetClientOperationId: 'op_r2',
    });
    expect(engine.undo()).toBe(true);
    expect(emitted[4]!.operation).toEqual({
      type: 'undo',
      sequence: 0,
      targetClientOperationId: 'op_u2',
    });
    expect(engine.undo()).toBe(true);
    expect(emitted[5]!.operation).toEqual({
      type: 'undo',
      sequence: 0,
      targetClientOperationId: 'op_u1',
    });
    expect(engine.undo()).toBe(false);

    // Base operation remains visible and cannot be undone
    expect(artwork.ctx.getLog().length).toBeGreaterThan(0);

    detach();
    engine.destroy();
  });

  it('applies subsequent stroke, shape, undo, redo, and clear commands and updates sequence', () => {
    const { artwork, engine, detach } = setupEngine();

    const snapshot = makeSnapshot({
      lastSequence: 1,
      undoableOperations: [
        makeDrawableEntry('op_0', 0, makeStrokeOp(0, 0.1)),
        makeDrawableEntry('op_1', 1, makeStrokeOp(1, 0.3)),
      ],
    });

    const subsequent: StoredCommandEntry[] = [
      {
        clientOperationId: 'cmd_undo_1',
        sequence: 2,
        operation: {
          type: 'undo',
          sequence: 2,
          targetClientOperationId: 'op_1',
        },
      },
      {
        clientOperationId: 'cmd_redo_1',
        sequence: 3,
        operation: {
          type: 'redo',
          sequence: 3,
          targetClientOperationId: 'op_1',
        },
      },
      {
        clientOperationId: 'op_4',
        sequence: 4,
        operation: makeShapeOp(4),
      },
      {
        clientOperationId: 'op_5',
        sequence: 5,
        operation: makeClearOp(5),
      },
    ];

    const result = engine.loadSnapshotState(snapshot, subsequent);
    expect(result).toMatchObject({
      lastSequence: 5,
      baseCount: 0,
      undoableCount: 4,
      redoCount: 0,
      knownAcceptedOperations: [
        { clientOperationId: 'op_0', sequence: 0 },
        { clientOperationId: 'op_1', sequence: 1 },
        { clientOperationId: 'cmd_undo_1', sequence: 2 },
        { clientOperationId: 'cmd_redo_1', sequence: 3 },
        { clientOperationId: 'op_4', sequence: 4 },
        { clientOperationId: 'op_5', sequence: 5 },
      ],
    });

    // Clear left canvas empty, and undoing clear restores prior artwork
    expect(artwork.ctx.getLog()).toEqual([]);
    expect(engine.undo()).toBe(true);
    expect(artwork.ctx.getLog().length).toBeGreaterThan(0);

    detach();
    engine.destroy();
  });

  it('handles an empty snapshot cleanly', () => {
    const { artwork, engine, detach } = setupEngine();
    const emitted: CommittedDrawingCommand[] = [];
    engine.subscribeCommands((cmd) => emitted.push(cmd));

    const result = engine.loadSnapshotState(makeSnapshot(), []);
    expect(result).toEqual({
      lastSequence: -1,
      baseCount: 0,
      undoableCount: 0,
      redoCount: 0,
      knownAcceptedOperations: [],
    });
    expect(artwork.ctx.getLog()).toEqual([]);
    expect(engine.canUndo()).toBe(false);
    expect(engine.canRedo()).toBe(false);
    expect(emitted).toHaveLength(0);

    engine.beginStroke(1, 50, 50);
    engine.endStroke(1);
    expect(emitted[0]!.operation.sequence).toBe(0);

    detach();
    engine.destroy();
  });

  it('supports maximum history limit and evicts oldest undoable into base on subsequent drawable op', () => {
    const { engine, detach } = setupEngine(DEFAULT_HISTORY_LIMIT);
    const undoable: StoredDrawableEntry[] = [];
    for (let i = 0; i < DEFAULT_HISTORY_LIMIT; i++) {
      undoable.push(
        makeDrawableEntry(
          `op_${i}`,
          i,
          makeStrokeOp(i, (i % 10) * 0.08 + 0.05),
        ),
      );
    }

    const result = engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: DEFAULT_HISTORY_LIMIT - 1,
        undoableOperations: undoable,
      }),
      [
        {
          clientOperationId: `op_${DEFAULT_HISTORY_LIMIT}`,
          sequence: DEFAULT_HISTORY_LIMIT,
          operation: makeStrokeOp(DEFAULT_HISTORY_LIMIT, 0.5),
        },
      ],
    );

    expect(result).toMatchObject({
      lastSequence: DEFAULT_HISTORY_LIMIT,
      baseCount: 1,
      undoableCount: DEFAULT_HISTORY_LIMIT,
      redoCount: 0,
    });
    expect(result.knownAcceptedOperations).toHaveLength(
      DEFAULT_HISTORY_LIMIT + 1,
    );
    expect(engine.getHistoryCounts()).toEqual({
      undo: DEFAULT_HISTORY_LIMIT,
      redo: 0,
    });

    detach();
    engine.destroy();
  });

  it('rejects invalid snapshot version, duplicate IDs, sequence gaps/duplicates, and invalid undo/redo targets atomically', () => {
    const { artwork, engine, detach } = setupEngine();

    // Seed engine with an existing stroke to verify atomicity on failure
    engine.beginStroke(1, 100, 100);
    engine.endStroke(1);
    const initialLog = artwork.ctx.getLog();
    const initialOps = engine.getOperations();

    // 1. Invalid snapshot version
    expect(() =>
      engine.loadSnapshotState({ ...makeSnapshot(), version: 2 }),
    ).toThrow();

    // 2. Duplicate clientOperationId across snapshot arrays
    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 1,
          baseOperations: [makeDrawableEntry('dup_id', 0, makeStrokeOp(0))],
          undoableOperations: [makeDrawableEntry('dup_id', 1, makeStrokeOp(1))],
        }),
      ),
    ).toThrow(/Duplicate clientOperationId/i);

    // 3. Sequence gap in subsequentOperations
    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 0,
          undoableOperations: [makeDrawableEntry('op_0', 0, makeStrokeOp(0))],
        }),
        [
          {
            clientOperationId: 'op_2',
            sequence: 2,
            operation: makeStrokeOp(2),
          },
        ],
      ),
    ).toThrow(/sequence gap/i);

    // 4. Duplicate / out-of-order subsequent sequence
    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 1,
          undoableOperations: [
            makeDrawableEntry('op_0', 0, makeStrokeOp(0)),
            makeDrawableEntry('op_1', 1, makeStrokeOp(1)),
          ],
        }),
        [
          {
            clientOperationId: 'op_dup_seq',
            sequence: 1,
            operation: makeStrokeOp(1),
          },
        ],
      ),
    ).toThrow(/out-of-order/i);

    // 5. Invalid undo target
    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 0,
          undoableOperations: [makeDrawableEntry('op_0', 0, makeStrokeOp(0))],
        }),
        [
          {
            clientOperationId: 'bad_undo',
            sequence: 1,
            operation: {
              type: 'undo',
              sequence: 1,
              targetClientOperationId: 'nonexistent',
            },
          },
        ],
      ),
    ).toThrow(/undo target/i);

    // 6. Invalid redo target
    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 0,
          undoableOperations: [makeDrawableEntry('op_0', 0, makeStrokeOp(0))],
        }),
        [
          {
            clientOperationId: 'bad_redo',
            sequence: 1,
            operation: {
              type: 'redo',
              sequence: 1,
              targetClientOperationId: 'op_0',
            },
          },
        ],
      ),
    ).toThrow(/redo target/i);

    // Prior engine state must remain completely untouched
    expect(artwork.ctx.getLog()).toEqual(initialLog);
    expect(engine.getOperations()).toEqual(initialOps);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });

    detach();
    engine.destroy();
  });

  it('rolls back canvas surface atomically if ImageData snapshot capture fails mid-restoration', () => {
    const { artwork, engine, detach } = setupEngine();

    engine.beginStroke(1, 100, 100);
    engine.endStroke(1);
    const beforeLog = artwork.ctx.getLog();
    const beforeOps = engine.getOperations();

    // Allow initial previousSurfaceSnapshot capture, then return null mid-rebuild
    let calls = 0;
    const origGetImageData = artwork.ctx.getImageData;
    artwork.ctx.getImageData = vi.fn(() => {
      calls++;
      if (calls >= 2) {
        return null as unknown as ImageData;
      }
      return origGetImageData();
    });

    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 1,
          undoableOperations: [
            makeDrawableEntry('op_0', 0, makeStrokeOp(0, 0.2)),
            makeDrawableEntry('op_1', 1, makeShapeOp(1)),
          ],
        }),
      ),
    ).toThrow(/Failed to capture undo ImageData/i);

    expect(artwork.ctx.getLog()).toEqual(beforeLog);
    expect(engine.getOperations()).toEqual(beforeOps);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });

    detach();
    engine.destroy();
  });

  it('supports repeated restoration into an already-used engine without leaking prior state', () => {
    const { engine, detach } = setupEngine();

    engine.beginStroke(1, 80, 80);
    engine.endStroke(1);

    engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 0,
        undoableOperations: [makeDrawableEntry('first_0', 0, makeStrokeOp(0))],
      }),
    );
    expect(engine.getOperations()).toHaveLength(1);

    engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 1,
        baseOperations: [makeDrawableEntry('second_0', 0, makeStrokeOp(0))],
        undoableOperations: [makeDrawableEntry('second_1', 1, makeShapeOp(1))],
      }),
    );
    expect(engine.getOperations()).toHaveLength(2);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });

    detach();
    engine.destroy();
  });

  it('produces identical canvas artwork and undo/redo states as an uninterrupted engine', () => {
    const live = setupEngine(3);
    const restored = setupEngine(3);

    const liveCommands: CommittedDrawingCommand[] = [];
    live.engine.subscribeCommands((cmd) => liveCommands.push(cmd));

    // Uninterrupted session exceeding historyLimit (3): 4 strokes + shape + undo + redo
    for (let i = 0; i < 4; i++) {
      live.engine.beginStroke(i + 1, 100 + i * 80, 150);
      live.engine.extendStroke(i + 1, [
        { clientX: 140 + i * 80, clientY: 220 },
      ]);
      live.engine.endStroke(i + 1);
    }
    live.engine.setBrushStyle({ tool: 'rectangle', color: '#ef4444' });
    live.engine.beginStroke(5, 300, 300);
    live.engine.extendStroke(5, [{ clientX: 500, clientY: 450 }]);
    live.engine.endStroke(5);
    live.engine.undo();

    // Server snapshot after first 4 ops (seq 0..3): op0 evicted to base, [op1, op2, op3] undoable
    const snapshot = makeSnapshot({
      lastSequence: 3,
      baseOperations: [
        makeDrawableEntry(
          liveCommands[0]!.clientOperationId,
          0,
          liveCommands[0]!.operation as DrawingOperation,
        ),
      ],
      undoableOperations: [1, 2, 3].map((idx) =>
        makeDrawableEntry(
          liveCommands[idx]!.clientOperationId,
          idx,
          liveCommands[idx]!.operation as DrawingOperation,
        ),
      ),
      redoOperations: [],
    });

    const subsequent: StoredCommandEntry[] = [
      {
        clientOperationId: liveCommands[4]!.clientOperationId,
        sequence: 4,
        operation: liveCommands[4]!.operation,
      },
      {
        clientOperationId: liveCommands[5]!.clientOperationId,
        sequence: 5,
        operation: {
          type: 'undo',
          sequence: 5,
          targetClientOperationId: liveCommands[4]!.clientOperationId,
        },
      },
    ];

    restored.engine.loadSnapshotState(snapshot, subsequent);

    expect(restored.artwork.ctx.getLog()).toEqual(live.artwork.ctx.getLog());
    expect(restored.engine.getHistoryCounts()).toEqual(
      live.engine.getHistoryCounts(),
    );

    // Subsequent redo and undo match pixel-for-pixel
    expect(restored.engine.redo()).toBe(live.engine.redo());
    expect(restored.artwork.ctx.getLog()).toEqual(live.artwork.ctx.getLog());

    expect(restored.engine.undo()).toBe(live.engine.undo());
    expect(restored.artwork.ctx.getLog()).toEqual(live.artwork.ctx.getLog());

    live.detach();
    live.engine.destroy();
    restored.detach();
    restored.engine.destroy();
  });

  it('restores active direct-brush gesture and committed artwork cleanly on mid-reconstruction failure', () => {
    const { artwork, engine, detach } = setupEngine();

    // Commit one initial stroke
    engine.beginStroke(1, 50, 50);
    engine.endStroke(1);
    const committedLog = artwork.ctx.getLog();

    // Begin an active direct-brush stroke
    engine.beginStroke(10, 120, 120);
    engine.extendStroke(10, [{ clientX: 180, clientY: 180 }]);
    expect(engine.isStrokeActive()).toBe(true);
    expect(engine.getActivePointerId()).toBe(10);
    const activePointCount = engine.getActivePointCount();

    // Allow initial captureArtworkSnapshot(), fail mid-rebuild
    let calls = 0;
    const origGetImageData = artwork.ctx.getImageData;
    artwork.ctx.getImageData = vi.fn(() => {
      calls++;
      if (calls >= 2) {
        return null as unknown as ImageData;
      }
      return origGetImageData();
    });

    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 0,
          undoableOperations: [makeDrawableEntry('op_0', 0, makeStrokeOp(0))],
        }),
      ),
    ).toThrow(/Failed to capture undo ImageData/i);

    // Active gesture is preserved
    expect(engine.isStrokeActive()).toBe(true);
    expect(engine.getActivePointerId()).toBe(10);
    expect(engine.getActivePointCount()).toBe(activePointCount);

    // Cancelling the restored active gesture restores committed artwork without partial stroke pixels
    expect(engine.cancelStroke(10)).toBe(true);
    expect(artwork.ctx.getLog()).toEqual(committedLog);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });

    detach();
    engine.destroy();
  });

  it('restores active eraser gesture and committed artwork cleanly on mid-reconstruction failure', () => {
    const { artwork, engine, detach } = setupEngine();

    engine.beginStroke(1, 50, 50);
    engine.endStroke(1);
    const committedLog = artwork.ctx.getLog();

    engine.setBrushStyle({ tool: 'eraser' });
    engine.beginStroke(20, 60, 60);
    engine.extendStroke(20, [{ clientX: 90, clientY: 90 }]);
    expect(engine.isStrokeActive()).toBe(true);

    let calls = 0;
    const origGetImageData = artwork.ctx.getImageData;
    artwork.ctx.getImageData = vi.fn(() => {
      calls++;
      if (calls >= 2) {
        return null as unknown as ImageData;
      }
      return origGetImageData();
    });

    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 0,
          undoableOperations: [makeDrawableEntry('op_0', 0, makeStrokeOp(0))],
        }),
      ),
    ).toThrow(/Failed to capture undo ImageData/i);

    expect(engine.isStrokeActive()).toBe(true);
    expect(engine.getActivePointerId()).toBe(20);
    expect(engine.cancelStroke(20)).toBe(true);
    expect(artwork.ctx.getLog()).toEqual(committedLog);

    detach();
    engine.destroy();
  });

  it('restores active shape preview gesture and preview canvas cleanly on mid-reconstruction failure', () => {
    const { artwork, preview, engine, detach } = setupEngine();

    engine.beginStroke(1, 50, 50);
    engine.endStroke(1);
    const committedLog = artwork.ctx.getLog();

    engine.setBrushStyle({ tool: 'rectangle', color: '#ef4444' });
    engine.beginStroke(30, 200, 200);
    engine.extendStroke(30, [{ clientX: 400, clientY: 350 }]);
    const previewLogBefore = preview.ctx.getLog();
    expect(previewLogBefore.length).toBeGreaterThan(0);

    let calls = 0;
    const origGetImageData = artwork.ctx.getImageData;
    artwork.ctx.getImageData = vi.fn(() => {
      calls++;
      if (calls >= 2) {
        return null as unknown as ImageData;
      }
      return origGetImageData();
    });

    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 0,
          undoableOperations: [makeDrawableEntry('op_0', 0, makeStrokeOp(0))],
        }),
      ),
    ).toThrow(/Failed to capture undo ImageData/i);

    expect(engine.isStrokeActive()).toBe(true);
    expect(engine.getActivePointerId()).toBe(30);
    expect(preview.ctx.getLog()).toEqual(previewLogBefore);
    expect(artwork.ctx.getLog()).toEqual(committedLog);

    // Restored shape gesture can still commit cleanly
    expect(engine.endStroke(30)).toBe(true);
    expect(engine.getHistoryCounts()).toEqual({ undo: 2, redo: 0 });

    detach();
    engine.destroy();
  });

  it('cancels any previously active gesture when snapshot restoration succeeds', () => {
    const { engine, detach } = setupEngine();

    engine.beginStroke(40, 100, 100);
    engine.extendStroke(40, [{ clientX: 150, clientY: 150 }]);
    expect(engine.isStrokeActive()).toBe(true);

    engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 0,
        undoableOperations: [makeDrawableEntry('op_0', 0, makeStrokeOp(0))],
      }),
    );

    expect(engine.isStrokeActive()).toBe(false);
    expect(engine.getActivePointerId()).toBeNull();
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });

    detach();
    engine.destroy();
  });

  it('rolls back surface and preserves engine state if HistoryManager.restoreStacks throws', () => {
    const { artwork, engine, detach } = setupEngine();

    engine.beginStroke(1, 50, 50);
    engine.endStroke(1);
    const beforeLog = artwork.ctx.getLog();
    const beforeOps = engine.getOperations();

    const restoreSpy = vi
      .spyOn(HistoryManager.prototype, 'restoreStacks')
      .mockImplementationOnce(() => {
        throw new Error('simulated history failure');
      });

    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 1,
          undoableOperations: [
            makeDrawableEntry('op_0', 0, makeStrokeOp(0, 0.4)),
            makeDrawableEntry('op_1', 1, makeShapeOp(1)),
          ],
        }),
      ),
    ).toThrow('simulated history failure');

    restoreSpy.mockRestore();

    expect(artwork.ctx.getLog()).toEqual(beforeLog);
    expect(engine.getOperations()).toEqual(beforeOps);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });

    detach();
    engine.destroy();
  });

  it('preserves previous artwork, history, operations, sequence, and active gesture when surface.render() throws', () => {
    const { artwork, preview, surface, engine, detach } = setupEngine();
    const emitted: CommittedDrawingCommand[] = [];
    engine.subscribeCommands((cmd) => emitted.push(cmd));

    // Commit 1 stroke (seq 0)
    engine.beginStroke(1, 50, 50);
    engine.endStroke(1);
    const committedLog = artwork.ctx.getLog();
    const committedOps = engine.getOperations();

    // Start an active shape gesture (pointer 50)
    engine.setBrushStyle({ tool: 'rectangle', color: '#ef4444' });
    engine.beginStroke(50, 150, 150);
    engine.extendStroke(50, [{ clientX: 250, clientY: 250 }]);
    const previewLogBefore = preview.ctx.getLog();

    // Force surface.render() to throw on the final render call inside loadSnapshotState()
    // (1st render() call is inside cancelStroke(), 2nd is the final render() before restoreStacks())
    let renderCalls = 0;
    const renderSpy = vi.spyOn(surface, 'render').mockImplementation(() => {
      renderCalls++;
      if (renderCalls === 2) {
        throw new Error('simulated render failure');
      }
    });

    expect(() =>
      engine.loadSnapshotState(
        makeSnapshot({
          lastSequence: 1,
          undoableOperations: [
            makeDrawableEntry('new_0', 0, makeStrokeOp(0, 0.4)),
            makeDrawableEntry('new_1', 1, makeShapeOp(1)),
          ],
        }),
      ),
    ).toThrow('simulated render failure');

    renderSpy.mockRestore();

    // Previous artwork, preview, history, operations, and active gesture are all retained
    expect(artwork.ctx.getLog()).toEqual(committedLog);
    expect(preview.ctx.getLog()).toEqual(previewLogBefore);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });
    expect(engine.getOperations()).toEqual(committedOps);
    expect(engine.isStrokeActive()).toBe(true);
    expect(engine.getActivePointerId()).toBe(50);

    // Completing the preserved gesture still receives sequence 1 (previous nextSequence)
    expect(engine.endStroke(50)).toBe(true);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]!.operation.sequence).toBe(1);
    expect(engine.getHistoryCounts()).toEqual({ undo: 2, redo: 0 });

    detach();
    engine.destroy();
  });
});

describe('M3.7.3a DrawingEngine delta restoration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores a cold-start delta from sequence -1 without command emissions', () => {
    const { artwork, engine, detach } = setupEngine();
    const emitted: CommittedDrawingCommand[] = [];
    engine.subscribeCommands((cmd) => emitted.push(cmd));

    const result = engine.loadColdStartDelta([
      {
        clientOperationId: 'cold_0',
        sequence: 0,
        operation: makeStrokeOp(0, 0.1),
      },
      {
        clientOperationId: 'cold_1',
        sequence: 1,
        operation: makeShapeOp(1),
      },
      {
        clientOperationId: 'cold_undo_1',
        sequence: 2,
        operation: {
          type: 'undo',
          sequence: 2,
          targetClientOperationId: 'cold_1',
        },
      },
    ]);

    expect(result).toMatchObject({
      lastSequence: 2,
      baseCount: 0,
      undoableCount: 1,
      redoCount: 1,
      knownAcceptedOperations: [
        { clientOperationId: 'cold_0', sequence: 0 },
        { clientOperationId: 'cold_1', sequence: 1 },
        { clientOperationId: 'cold_undo_1', sequence: 2 },
      ],
    });
    expect(engine.getCanonicalSequence()).toBe(2);
    expect(engine.hasPendingLocalCommands()).toBe(false);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 1 });
    expect(artwork.ctx.getLog().length).toBeGreaterThan(0);
    expect(emitted).toHaveLength(0);

    // Next local stroke gets sequence 3
    engine.beginStroke(1, 100, 100);
    engine.endStroke(1);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.operation.sequence).toBe(3);

    detach();
    engine.destroy();
  });

  it('applies incremental stroke, shape, undo, redo, and clear delta operations contiguously without command emissions', () => {
    const { artwork, engine, detach } = setupEngine();
    const emitted: CommittedDrawingCommand[] = [];
    engine.subscribeCommands((cmd) => emitted.push(cmd));

    engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 0,
        undoableOperations: [
          makeDrawableEntry('op_0', 0, makeStrokeOp(0, 0.1)),
        ],
      }),
    );

    const delta1 = engine.applyDeltaOperations([
      {
        clientOperationId: 'op_1',
        sequence: 1,
        operation: makeShapeOp(1),
      },
      {
        clientOperationId: 'op_undo_1',
        sequence: 2,
        operation: {
          type: 'undo',
          sequence: 2,
          targetClientOperationId: 'op_1',
        },
      },
      {
        clientOperationId: 'op_redo_1',
        sequence: 3,
        operation: {
          type: 'redo',
          sequence: 3,
          targetClientOperationId: 'op_1',
        },
      },
    ]);

    expect(delta1).toMatchObject({
      lastSequence: 3,
      baseCount: 0,
      undoableCount: 2,
      redoCount: 0,
      knownAcceptedOperations: [
        { clientOperationId: 'op_1', sequence: 1 },
        { clientOperationId: 'op_undo_1', sequence: 2 },
        { clientOperationId: 'op_redo_1', sequence: 3 },
      ],
    });
    expect(engine.getCanonicalSequence()).toBe(3);
    expect(engine.getHistoryCounts()).toEqual({ undo: 2, redo: 0 });
    expect(emitted).toHaveLength(0);

    // Incremental clear operation is undoable
    const delta2 = engine.applyDeltaOperations([
      {
        clientOperationId: 'op_clear_4',
        sequence: 4,
        operation: makeClearOp(4),
      },
    ]);
    expect(delta2.lastSequence).toBe(4);
    expect(artwork.ctx.getLog()).toEqual([]);
    expect(emitted).toHaveLength(0);

    expect(engine.undo()).toBe(true);
    expect(artwork.ctx.getLog().length).toBeGreaterThan(0);
    expect(emitted[0]!.operation).toEqual({
      type: 'undo',
      sequence: 0,
      targetClientOperationId: 'op_clear_4',
    });

    detach();
    engine.destroy();
  });

  it('rejects sequence gaps, duplicate sequences/IDs, and invalid undo/redo targets atomically', () => {
    const { artwork, engine, detach } = setupEngine();

    engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 1,
        undoableOperations: [
          makeDrawableEntry('op_0', 0, makeStrokeOp(0, 0.1)),
          makeDrawableEntry('op_1', 1, makeShapeOp(1)),
        ],
      }),
    );
    const beforeLog = artwork.ctx.getLog();
    const beforeOps = engine.getOperations();

    // Sequence gap (expects 2, receives 3)
    expect(() =>
      engine.applyDeltaOperations([
        { clientOperationId: 'op_3', sequence: 3, operation: makeStrokeOp(3) },
      ]),
    ).toThrow(/sequence gap/i);

    // Duplicate / out-of-order sequence
    expect(() =>
      engine.applyDeltaOperations([
        {
          clientOperationId: 'op_dup_seq',
          sequence: 1,
          operation: makeStrokeOp(1),
        },
      ]),
    ).toThrow(/out-of-order/i);

    // Duplicate clientOperationId already in engine
    expect(() =>
      engine.applyDeltaOperations([
        { clientOperationId: 'op_1', sequence: 2, operation: makeStrokeOp(2) },
      ]),
    ).toThrow(/Duplicate clientOperationId/i);

    // Invalid undo target
    expect(() =>
      engine.applyDeltaOperations([
        {
          clientOperationId: 'bad_undo',
          sequence: 2,
          operation: {
            type: 'undo',
            sequence: 2,
            targetClientOperationId: 'op_0',
          },
        },
      ]),
    ).toThrow(/undo target/i);

    // Invalid redo target
    expect(() =>
      engine.applyDeltaOperations([
        {
          clientOperationId: 'bad_redo',
          sequence: 2,
          operation: {
            type: 'redo',
            sequence: 2,
            targetClientOperationId: 'op_1',
          },
        },
      ]),
    ).toThrow(/redo target/i);

    expect(artwork.ctx.getLog()).toEqual(beforeLog);
    expect(engine.getOperations()).toEqual(beforeOps);
    expect(engine.getCanonicalSequence()).toBe(1);
    expect(engine.getHistoryCounts()).toEqual({ undo: 2, redo: 0 });

    detach();
    engine.destroy();
  });

  it('rolls back surface and preserves canonical state when surface.render() throws during applyDeltaOperations()', () => {
    const { artwork, surface, engine, detach } = setupEngine();

    engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 0,
        undoableOperations: [
          makeDrawableEntry('op_0', 0, makeStrokeOp(0, 0.1)),
        ],
      }),
    );
    const beforeLog = artwork.ctx.getLog();
    const beforeOps = engine.getOperations();

    const renderSpy = vi.spyOn(surface, 'render').mockImplementationOnce(() => {
      throw new Error('simulated delta render failure');
    });

    expect(() =>
      engine.applyDeltaOperations([
        {
          clientOperationId: 'op_1',
          sequence: 1,
          operation: makeShapeOp(1),
        },
      ]),
    ).toThrow('simulated delta render failure');

    renderSpy.mockRestore();

    expect(artwork.ctx.getLog()).toEqual(beforeLog);
    expect(engine.getOperations()).toEqual(beforeOps);
    expect(engine.getCanonicalSequence()).toBe(0);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });

    detach();
    engine.destroy();
  });

  it('refuses to mix unconfirmed local pending commands into canonical applyDeltaOperations() until confirmed by valid batch acks', () => {
    const { engine, detach } = setupEngine();
    const emitted: CommittedDrawingCommand[] = [];
    engine.subscribeCommands((cmd) => emitted.push(cmd));

    engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 0,
        undoableOperations: [
          makeDrawableEntry('op_0', 0, makeStrokeOp(0, 0.1)),
        ],
      }),
    );

    // Draw two local strokes (emitted[0] and emitted[1])
    engine.beginStroke(1, 200, 200);
    engine.endStroke(1);
    engine.beginStroke(2, 260, 260);
    engine.endStroke(2);
    expect(engine.hasPendingLocalCommands()).toBe(true);
    expect(emitted).toHaveLength(2);

    // 1. Cannot apply canonical delta while local commands are unconfirmed
    expect(() =>
      engine.applyDeltaOperations([
        {
          clientOperationId: 'server_3',
          sequence: 3,
          operation: makeShapeOp(3),
        },
      ]),
    ).toThrow(/unconfirmed local commands/i);

    // 2. Arbitrary / unknown operation ID or sequence gap cannot confirm local state
    expect(() =>
      engine.confirmAcceptedBatch({
        lastAcceptedSequence: 1,
        accepted: [{ clientOperationId: 'fabricated_id', sequence: 1 }],
      }),
    ).toThrow(/unknown or non-pending/i);
    expect(() =>
      engine.confirmAcceptedBatch({
        lastAcceptedSequence: 2,
        accepted: [
          { clientOperationId: emitted[0]!.clientOperationId, sequence: 2 },
        ],
      }),
    ).toThrow(/sequence gap/i);
    expect(engine.getCanonicalSequence()).toBe(0);
    expect(engine.hasPendingLocalCommands()).toBe(true);

    // 3. Partial valid ack confirms only the first stroke; second stroke remains pending
    const allConfirmedAfterFirst = engine.confirmAcceptedBatch({
      lastAcceptedSequence: 1,
      accepted: [
        { clientOperationId: emitted[0]!.clientOperationId, sequence: 1 },
      ],
    });
    expect(allConfirmedAfterFirst).toBe(false);
    expect(engine.getCanonicalSequence()).toBe(1);
    expect(engine.hasPendingLocalCommands()).toBe(true);

    expect(() =>
      engine.applyDeltaOperations([
        {
          clientOperationId: 'server_2',
          sequence: 2,
          operation: makeShapeOp(2),
        },
      ]),
    ).toThrow(/unconfirmed local commands/i);

    // 4. Valid ack for second stroke clears pending state and allows delta from 3
    const allConfirmedAfterSecond = engine.confirmAcceptedBatch({
      lastAcceptedSequence: 2,
      accepted: [
        { clientOperationId: emitted[1]!.clientOperationId, sequence: 2 },
      ],
    });
    expect(allConfirmedAfterSecond).toBe(true);
    expect(engine.getCanonicalSequence()).toBe(2);
    expect(engine.hasPendingLocalCommands()).toBe(false);

    const applied = engine.applyDeltaOperations([
      {
        clientOperationId: 'server_3',
        sequence: 3,
        operation: makeShapeOp(3),
      },
    ]);
    expect(applied.lastSequence).toBe(3);
    expect(engine.getCanonicalSequence()).toBe(3);

    detach();
    engine.destroy();
  });

  it('does not establish canonical server sequence state when loadOperations() replays non-server data', () => {
    const { engine, detach } = setupEngine();

    engine.loadSnapshotState(
      makeSnapshot({
        lastSequence: 2,
        undoableOperations: [
          makeDrawableEntry('op_0', 0, makeStrokeOp(0, 0.1)),
          makeDrawableEntry('op_1', 1, makeStrokeOp(1, 0.3)),
          makeDrawableEntry('op_2', 2, makeShapeOp(2)),
        ],
      }),
    );
    expect(engine.getCanonicalSequence()).toBe(2);

    const replayed = engine.loadOperations([
      makeStrokeOp(0, 0.2),
      makeStrokeOp(5, 0.4),
    ]);

    expect(replayed).toHaveLength(2);
    expect(engine.getOperations()).toHaveLength(2);
    expect(engine.canUndo()).toBe(false);
    expect(engine.canRedo()).toBe(false);
    expect(engine.getCanonicalSequence()).toBe(-1);
    expect(engine.hasPendingLocalCommands()).toBe(false);

    detach();
    engine.destroy();
  });

  it('handles duplicate-only retry ACKs and mixed duplicate+new ACKs cleanly in confirmAcceptedBatch()', () => {
    const { engine, detach } = setupEngine();
    const emitted: CommittedDrawingCommand[] = [];
    engine.subscribeCommands((cmd) => emitted.push(cmd));

    // Draw op_0 and confirm it
    engine.beginStroke(1, 100, 100);
    engine.endStroke(1);
    const op0Id = emitted[0]!.clientOperationId;
    expect(
      engine.confirmAcceptedBatch({
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: op0Id, sequence: 0 }],
      }),
    ).toBe(true);
    expect(engine.getCanonicalSequence()).toBe(0);

    // Duplicate-only retry ACK for op_0 when canonicalSequence is already 0
    expect(
      engine.confirmAcceptedBatch({
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: op0Id, sequence: 0 }],
      }),
    ).toBe(true);
    expect(engine.getCanonicalSequence()).toBe(0);
    expect(engine.hasPendingLocalCommands()).toBe(false);

    // Draw op_1, then receive a mixed ACK containing already-confirmed op_0 + new op_1
    engine.beginStroke(2, 160, 160);
    engine.endStroke(2);
    const op1Id = emitted[1]!.clientOperationId;
    expect(engine.hasPendingLocalCommands()).toBe(true);

    expect(
      engine.confirmAcceptedBatch({
        lastAcceptedSequence: 1,
        accepted: [
          { clientOperationId: op0Id, sequence: 0 },
          { clientOperationId: op1Id, sequence: 1 },
        ],
      }),
    ).toBe(true);
    expect(engine.getCanonicalSequence()).toBe(1);
    expect(engine.hasPendingLocalCommands()).toBe(false);

    detach();
    engine.destroy();
  });
});
