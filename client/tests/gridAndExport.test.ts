import {
  DEFAULT_EXPORT_FILENAME,
  DEFAULT_GRID_SPACING,
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine';
import {
  canvasToPngBlob,
  downloadBlobAsFile,
} from '../src/features/drawing/canvas/export';

function createMock2dContext() {
  return {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over' as GlobalCompositeOperation,
    imageSmoothingEnabled: true,
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    rect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    closePath: vi.fn(),
    getImageData: vi.fn(
      (_x: number, _y: number, w: number, h: number) =>
        ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }) as unknown as ImageData,
    ),
    putImageData: vi.fn(),
  };
}

function createMockCanvas(cssWidth = 800, cssHeight = 600) {
  const ctx = createMock2dContext();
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
      right: cssWidth,
      bottom: cssHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })),
    toBlob: vi.fn((cb: (blob: Blob | null) => void, type?: string) => {
      cb(new Blob(['png-bytes'], { type: type ?? 'image/png' }));
    }),
  };

  return {
    element: canvas as unknown as HTMLCanvasElement,
    raw: canvas,
    ctx,
  };
}

describe('M2.8 grid overlay', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupEngine() {
    const offscreenCanvases: ReturnType<typeof createMockCanvas>[] = [];
    vi.stubGlobal('document', {
      createElement: vi.fn(() => {
        const created = createMockCanvas(
          LOGICAL_CANVAS_WIDTH,
          LOGICAL_CANVAS_HEIGHT,
        );
        offscreenCanvases.push(created);
        return created.element;
      }),
    });

    const display = createMockCanvas(800, 600);
    const surface = new CanvasSurface();
    const detach = surface.attach(display.element);
    surface.resize(800, 600, 1);
    const engine = new DrawingEngine({ surface });
    return { display, offscreenCanvases, surface, engine, detach };
  }

  it('draws grid lines only on displayCtx, aligned to logical coordinates across zoom, pan, and resize', () => {
    const { display, offscreenCanvases, engine, detach } = setupEngine();
    expect(DEFAULT_GRID_SPACING).toBe(60);
    expect(engine.isGridVisible()).toBe(false);

    display.ctx.moveTo.mockClear();
    display.ctx.lineTo.mockClear();
    display.ctx.stroke.mockClear();

    expect(engine.toggleGrid()).toBe(true);
    expect(engine.isGridVisible()).toBe(true);

    // Unzoomed 1200x900 with 60px spacing -> 19 interior vertical + 14 interior horizontal = 33 lines
    expect(display.ctx.stroke).toHaveBeenCalledTimes(1);
    expect(display.ctx.moveTo).toHaveBeenCalledTimes(33);

    // Artwork offscreen canvas must NOT have received any grid strokes
    const artworkCtx = offscreenCanvases[0]!.ctx;
    expect(artworkCtx.moveTo).not.toHaveBeenCalled();
    expect(artworkCtx.stroke).not.toHaveBeenCalled();

    // Zoom 2x centered -> visible logical region [300..900] x [225..675]
    display.ctx.moveTo.mockClear();
    display.ctx.lineTo.mockClear();
    engine.zoomAt(2, 400, 300);

    // Vertical grid lines in [300..900] at 60px steps: 300,360,...,900 (11 lines); first at x=0 on display
    expect(display.ctx.moveTo).toHaveBeenCalledWith(0, 0);
    expect(display.ctx.lineTo).toHaveBeenCalledWith(0, 600);

    // Resize to 400x300 DPR 2 (backing 800x600) -> grid still aligned
    display.ctx.moveTo.mockClear();
    engine.resize(400, 300, 2);
    expect(display.ctx.moveTo).toHaveBeenCalledWith(0, 0);

    // Disabling grid stops drawing grid lines
    display.ctx.stroke.mockClear();
    expect(engine.setGridVisible(false)).toBe(false);
    expect(display.ctx.stroke).not.toHaveBeenCalled();

    engine.destroy();
    detach();
  });

  it('does not alter operations or undo/redo history when toggling grid', () => {
    const { engine, detach } = setupEngine();

    engine.beginStroke(1, 200, 200);
    engine.extendStroke(1, [{ clientX: 300, clientY: 250 }]);
    engine.endStroke(1);

    const opsBefore = engine.getOperations();
    const historyBefore = engine.getHistoryAvailability();

    engine.toggleGrid();
    engine.toggleGrid();

    expect(engine.getOperations()).toEqual(opsBefore);
    expect(engine.getHistoryAvailability()).toEqual(historyBefore);

    engine.destroy();
    detach();
  });
});

describe('M2.8 PNG export and download', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exports from the canonical 1200x900 artworkCanvas regardless of zoom, pan, or grid state', async () => {
    const offscreenCanvases: ReturnType<typeof createMockCanvas>[] = [];
    vi.stubGlobal('document', {
      createElement: vi.fn(() => {
        const created = createMockCanvas(
          LOGICAL_CANVAS_WIDTH,
          LOGICAL_CANVAS_HEIGHT,
        );
        offscreenCanvases.push(created);
        return created.element;
      }),
    });

    const display = createMockCanvas(800, 600);
    const surface = new CanvasSurface();
    const detach = surface.attach(display.element);
    const engine = new DrawingEngine({ surface });

    engine.setGridVisible(true);
    engine.zoomAt(3, 200, 150);

    const blob = await engine.exportPngBlob();
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/png');

    const artworkCanvas = offscreenCanvases[0]!;
    expect(artworkCanvas.raw.width).toBe(LOGICAL_CANVAS_WIDTH);
    expect(artworkCanvas.raw.height).toBe(LOGICAL_CANVAS_HEIGHT);
    expect(artworkCanvas.raw.toBlob).toHaveBeenCalledTimes(1);
    expect(display.raw.toBlob).not.toHaveBeenCalled();

    engine.destroy();
    detach();
  });

  it('rejects cleanly when PNG encoding fails or surface/engine is destroyed', async () => {
    const failingCanvas = {
      toBlob: vi.fn((cb: (blob: Blob | null) => void) => cb(null)),
    } as unknown as HTMLCanvasElement;

    await expect(canvasToPngBlob(failingCanvas)).rejects.toThrow(
      'Failed to encode artwork as PNG.',
    );

    const surface = new CanvasSurface();
    const engine = new DrawingEngine({ surface });
    engine.destroy();
    await expect(engine.exportPngBlob()).rejects.toThrow(
      'Cannot export from a destroyed DrawingEngine.',
    );
  });

  it('downloads Blob with safe filename, defers URL revocation on success, and revokes immediately on click failure', () => {
    vi.useFakeTimers();
    let counter = 0;
    const createObjectURL = vi.fn(() => `blob:draw-battle/test-${++counter}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const remove = vi.fn();
    const anchor = {
      href: '',
      download: '',
      rel: '',
      style: { display: '' },
      click: vi.fn(),
      remove,
    };
    const appendChild = vi.fn();
    vi.stubGlobal('document', {
      createElement: vi.fn(() => anchor),
      body: { appendChild },
    });

    const blob = new Blob(['test'], { type: 'image/png' });
    downloadBlobAsFile(blob);
    downloadBlobAsFile(blob, 'round-1.png');

    expect(remove).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenNthCalledWith(
      1,
      'blob:draw-battle/test-1',
    );
    expect(revokeObjectURL).toHaveBeenNthCalledWith(
      2,
      'blob:draw-battle/test-2',
    );

    anchor.click = vi.fn(() => {
      throw new Error('click failed');
    });
    expect(() => downloadBlobAsFile(blob)).toThrow('click failed');
    expect(anchor.download).toBe(DEFAULT_EXPORT_FILENAME);
    expect(remove).toHaveBeenCalledTimes(3);
    expect(revokeObjectURL).toHaveBeenCalledTimes(3);
    expect(revokeObjectURL).toHaveBeenNthCalledWith(
      3,
      'blob:draw-battle/test-3',
    );
    vi.useRealTimers();
  });
});
