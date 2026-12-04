import {
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  type DrawingOperation,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CanvasSurface,
  DEFAULT_VIEWPORT,
  DrawingCanvas,
  DrawingEngine,
  DrawingToolbar,
  DrawingWorkspace,
  HistoryManager,
  bindDrawingPointerEvents,
  canvasToPngBlob,
  clampViewport,
  clampZoom,
  downloadBlobAsFile,
  isShapeTool,
  replayDrawingOperations,
  useCanvasSurface,
  useDrawingEngine,
} from '../src/features/drawing/index';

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
      cb(new Blob(['png'], { type: type ?? 'image/png' }));
    }),
  };
  return { element: canvas as unknown as HTMLCanvasElement, ctx };
}

describe('M2.9 reusable drawing API barrel and lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exports the complete reusable drawing surface, engine, hooks, and components', () => {
    expect(typeof CanvasSurface).toBe('function');
    expect(typeof DrawingEngine).toBe('function');
    expect(typeof HistoryManager).toBe('function');
    expect(typeof replayDrawingOperations).toBe('function');
    expect(typeof canvasToPngBlob).toBe('function');
    expect(typeof downloadBlobAsFile).toBe('function');
    expect(typeof bindDrawingPointerEvents).toBe('function');
    expect(typeof useCanvasSurface).toBe('function');
    expect(typeof useDrawingEngine).toBe('function');
    expect(typeof DrawingCanvas).toBe('function');
    expect(typeof DrawingToolbar).toBe('function');
    expect(typeof DrawingWorkspace).toBe('function');
    expect(isShapeTool('rectangle')).toBe(true);
    expect(clampZoom(10)).toBeLessThanOrEqual(4);
    expect(clampViewport(DEFAULT_VIEWPORT)).toEqual(DEFAULT_VIEWPORT);
  });

  it('supports loadOperations, subscriptions, unsubscribe cleanup, PNG export, and safe destroy', async () => {
    vi.stubGlobal('document', {
      createElement: vi.fn(
        () =>
          createMockCanvas(LOGICAL_CANVAS_WIDTH, LOGICAL_CANVAS_HEIGHT).element,
      ),
    });

    const display = createMockCanvas(800, 600);
    const engine = new DrawingEngine();
    const detach = engine.attach(display.element);

    const historyCalls: Array<{ canUndo: boolean; canRedo: boolean }> = [];
    const viewportCalls: number[] = [];
    const gridCalls: boolean[] = [];

    const unsubHistory = engine.subscribeHistory((h) => historyCalls.push(h));
    const unsubViewport = engine.subscribeViewport((v) =>
      viewportCalls.push(v.zoom),
    );
    const unsubGrid = engine.subscribeGrid((g) => gridCalls.push(g));

    const ops: DrawingOperation[] = [
      {
        type: 'stroke',
        sequence: 0,
        tool: 'brush',
        color: '#242238',
        size: 10,
        opacity: 100,
        points: [
          { x: 0.2, y: 0.2 },
          { x: 0.8, y: 0.8 },
        ],
      },
    ];
    engine.loadOperations(ops);
    expect(engine.getOperations()).toEqual(ops);

    engine.zoomAt(2);
    engine.toggleGrid();
    expect(viewportCalls).toContain(2);
    expect(gridCalls).toContain(true);

    const blob = await engine.exportPngBlob();
    expect(blob.type).toBe('image/png');

    unsubHistory();
    unsubViewport();
    unsubGrid();

    const prevViewportCount = viewportCalls.length;
    engine.resetViewport();
    expect(viewportCalls.length).toBe(prevViewportCount);

    detach();
    engine.destroy();
    expect(engine.beginStroke(1, 100, 100)).toBe(false);
    expect(engine.undo()).toBe(false);
    expect(engine.redo()).toBe(false);
    expect(engine.clear()).toBe(false);
  });
});
