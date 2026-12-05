import { DEFAULT_HISTORY_LIMIT } from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine.js';
import { HistoryManager } from '../src/features/drawing/canvas/HistoryManager.js';

function createSnapshotMockContext() {
  let version = 0;
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(() => {
      version += 1;
    }),
    fillRect: vi.fn(() => {
      version += 1;
    }),
    strokeRect: vi.fn(() => {
      version += 1;
    }),
    drawImage: vi.fn(() => {
      version += 1;
    }),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(() => {
      version += 1;
    }),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    stroke: vi.fn(() => {
      version += 1;
    }),
    getImageData: vi.fn(() => ({ version }) as unknown as ImageData),
    putImageData: vi.fn((snap: ImageData) => {
      version = (snap as unknown as { version: number }).version;
    }),
    getVersion: () => version,
    fillStyle: '#ffffff',
    strokeStyle: '#242238',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 6,
    lineCap: 'round',
    lineJoin: 'round',
    imageSmoothingEnabled: true,
  };
}

function createMockCanvas(cssWidth = 600, cssHeight = 450) {
  const ctx = createSnapshotMockContext();
  const canvas = {
    width: 0,
    height: 0,
    clientWidth: cssWidth,
    clientHeight: cssHeight,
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

describe('M2.5 HistoryManager', () => {
  it('defaults to DEFAULT_HISTORY_LIMIT (50), supports undo/redo, clears redo on new push, and evicts oldest entry at capacity', () => {
    const manager = new HistoryManager<string>();
    expect(manager.maxEntries).toBe(DEFAULT_HISTORY_LIMIT);
    expect(manager.canUndo()).toBe(false);
    expect(manager.canRedo()).toBe(false);
    expect(manager.undo('s0')).toBeNull();
    expect(manager.redo('s0')).toBeNull();

    manager.push('s0');
    manager.push('s1');
    expect(manager.getUndoCount()).toBe(2);

    expect(manager.undo('s2')).toBe('s1');
    expect(manager.canRedo()).toBe(true);
    expect(manager.redo('s1')).toBe('s2');

    // New action after undo invalidates redo branch
    expect(manager.undo('s2')).toBe('s1');
    manager.push('s1_branch');
    expect(manager.canRedo()).toBe(false);

    // Bounded history limit evicts oldest entry
    const bounded = new HistoryManager<number>(3);
    bounded.push(1);
    bounded.push(2);
    bounded.push(3);
    bounded.push(4);
    expect(bounded.getUndoCount()).toBe(3);
    expect(bounded.undo(5)).toBe(4);
    expect(bounded.undo(4)).toBe(3);
    expect(bounded.undo(3)).toBe(2);
    expect(bounded.undo(2)).toBeNull();
  });

  it('restores undo and redo stacks with exact pop order and isolates caller arrays', () => {
    const manager = new HistoryManager<string>(5);
    const inputUndo = ['s0', 's1', 's2'];
    const inputRedo = ['s5', 's4'];

    manager.restoreStacks(inputUndo, inputRedo);

    // Mutating caller arrays must not affect internal stacks
    inputUndo.push('mutated_undo');
    inputUndo[0] = 'corrupted';
    inputRedo.pop();

    expect(manager.getUndoCount()).toBe(3);
    expect(manager.getRedoCount()).toBe(2);
    expect(manager.canUndo()).toBe(true);
    expect(manager.canRedo()).toBe(true);

    // Undo pops from end of undoStack (s2 -> s1 -> s0)
    expect(manager.undo('s3')).toBe('s2');
    expect(manager.undo('s2')).toBe('s1');
    expect(manager.undo('s1')).toBe('s0');
    expect(manager.undo('s0')).toBeNull();

    // Redo pops from end of redoStack: current redoStack is ['s5', 's4', 's3', 's2', 's1']
    expect(manager.redo('s0')).toBe('s1');
    expect(manager.redo('s1')).toBe('s2');
    expect(manager.redo('s2')).toBe('s3');
    expect(manager.redo('s3')).toBe('s4');
    expect(manager.redo('s4')).toBe('s5');
    expect(manager.redo('s5')).toBeNull();
  });

  it('clears both stacks when restored with empty arrays', () => {
    const manager = new HistoryManager<string>(4);
    manager.push('s0');
    manager.push('s1');
    expect(manager.undo('s2')).toBe('s1');
    expect(manager.getUndoCount()).toBe(1);
    expect(manager.getRedoCount()).toBe(1);

    manager.restoreStacks([], []);

    expect(manager.getUndoCount()).toBe(0);
    expect(manager.getRedoCount()).toBe(0);
    expect(manager.canUndo()).toBe(false);
    expect(manager.canRedo()).toBe(false);
    expect(manager.undo('s1')).toBeNull();
    expect(manager.redo('s1')).toBeNull();
  });

  it('rejects non-arrays, nullish entries, and over-capacity stacks atomically without modifying existing stacks', () => {
    const manager = new HistoryManager<string>(2);
    manager.push('existing_undo');
    manager.push('existing_undo_2');
    expect(manager.undo('current')).toBe('existing_undo_2');
    // State now: undoStack = ['existing_undo'], redoStack = ['current']

    // Non-array inputs
    expect(() =>
      manager.restoreStacks('not-an-array' as unknown as string[], []),
    ).toThrow(TypeError);
    expect(() =>
      manager.restoreStacks([], null as unknown as string[]),
    ).toThrow(TypeError);

    // Null / undefined / sparse hole entries
    expect(() =>
      manager.restoreStacks(['a', null as unknown as string], ['b']),
    ).toThrow(TypeError);
    expect(() =>
      manager.restoreStacks(['a'], [undefined as unknown as string]),
    ).toThrow(TypeError);
    const sparse: string[] = [];
    sparse[1] = 'b';
    expect(() => manager.restoreStacks(sparse, [])).toThrow(TypeError);

    // Over-capacity undoStack (valid redoStack)
    expect(() => manager.restoreStacks(['u1', 'u2', 'u3'], ['r1'])).toThrow(
      RangeError,
    );

    // Over-capacity redoStack (valid undoStack must NOT overwrite internal undoStack)
    expect(() => manager.restoreStacks(['u1'], ['r1', 'r2', 'r3'])).toThrow(
      RangeError,
    );

    // Previous stacks must remain completely untouched
    expect(manager.getUndoCount()).toBe(1);
    expect(manager.getRedoCount()).toBe(1);
    expect(manager.undo('now')).toBe('existing_undo');
    expect(manager.redo('existing_undo')).toBe('now');
    expect(manager.redo('now')).toBe('current');
  });
});

describe('M2.5 DrawingEngine undo, redo, clear, and limits', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupEngine(historyLimit = 50) {
    const artwork = createMockCanvas(1200, 900);
    const preview = createMockCanvas(1200, 900);
    const display = createMockCanvas(600, 450);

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

  it('records completed actions, ignores cancelled gestures, and restores exact snapshots on undo/redo/clear', () => {
    const { artwork, engine, detach } = setupEngine();
    const availabilityEvents: Array<{ canUndo: boolean; canRedo: boolean }> =
      [];
    const unsubscribe = engine.subscribeHistory((state) => {
      availabilityEvents.push(state);
    });

    // Empty undo/redo do nothing
    expect(engine.undo()).toBe(false);
    expect(engine.redo()).toBe(false);

    // Cancelled direct brush stroke restores pre-stroke snapshot and does not enter history
    engine.beginStroke(1, 100, 100);
    engine.extendStroke(1, [{ clientX: 150, clientY: 150 }]);
    engine.cancelStroke(1);
    expect(engine.canUndo()).toBe(false);
    expect(artwork.ctx.putImageData).toHaveBeenCalledTimes(1);
    expect(artwork.ctx.getVersion()).toBe(0);

    // Completed brush stroke enters history (v0 -> v1)
    engine.beginStroke(2, 100, 100);
    engine.endStroke(2);
    expect(engine.canUndo()).toBe(true);
    expect(engine.getHistoryCounts()).toEqual({ undo: 1, redo: 0 });
    const afterBrushVersion = artwork.ctx.getVersion();
    expect(afterBrushVersion).toBeGreaterThan(0);

    // Completed filled rectangle enters history
    engine.setBrushStyle({ tool: 'rectangle', shapeMode: 'fill', opacity: 50 });
    engine.beginStroke(3, 120, 120);
    engine.extendStroke(3, [{ clientX: 220, clientY: 220 }]);
    engine.endStroke(3);
    expect(engine.getHistoryCounts()).toEqual({ undo: 2, redo: 0 });

    // Clear is undoable and redoable
    expect(engine.clear()).toBe(true);
    expect(engine.getHistoryCounts()).toEqual({ undo: 3, redo: 0 });
    expect(engine.undo()).toBe(true);
    expect(engine.getHistoryCounts()).toEqual({ undo: 2, redo: 1 });
    expect(engine.redo()).toBe(true);
    expect(engine.getHistoryCounts()).toEqual({ undo: 3, redo: 0 });

    // Undo back to initial v0
    expect(engine.undo()).toBe(true);
    expect(engine.undo()).toBe(true);
    expect(engine.undo()).toBe(true);
    expect(engine.canUndo()).toBe(false);
    expect(artwork.ctx.getVersion()).toBe(0);

    expect(availabilityEvents[0]).toEqual({ canUndo: true, canRedo: false });

    unsubscribe();
    detach();
    engine.destroy();
  });

  it('enforces configurable historyLimit without corrupting current artwork', () => {
    const { engine, detach } = setupEngine(3);

    for (let i = 0; i < 5; i++) {
      engine.beginStroke(i + 1, 50 + i * 20, 50);
      engine.endStroke(i + 1);
    }

    expect(engine.getHistoryCounts()).toEqual({ undo: 3, redo: 0 });
    expect(engine.undo()).toBe(true);
    expect(engine.undo()).toBe(true);
    expect(engine.undo()).toBe(true);
    expect(engine.undo()).toBe(false);

    detach();
    engine.destroy();
  });
});
