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
