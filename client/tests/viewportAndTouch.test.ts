import {
  DEFAULT_CANVAS_ZOOM,
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  MAX_CANVAS_ZOOM,
  MIN_CANVAS_ZOOM,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface';
import {
  clampViewport,
  clampZoom,
  DEFAULT_VIEWPORT,
  logicalToScreenWithViewport,
  panByDisplayDelta,
  screenToLogicalWithViewport,
  zoomAtPoint,
  type DisplayRect,
} from '../src/features/drawing/canvas/coordinates';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine';
import { bindDrawingPointerEvents } from '../src/features/drawing/hooks/useDrawingEngine';

function createMock2dContext(): CanvasRenderingContext2D {
  const ctx = {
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
  return ctx as unknown as CanvasRenderingContext2D;
}

function createInteractiveMockCanvas(cssWidth = 800, cssHeight = 600) {
  const ctx = createMock2dContext();
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const capturedPointers = new Set<number>();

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
    addEventListener: vi.fn(
      (type: string, handler: (event: unknown) => void) => {
        if (!listeners.has(type)) {
          listeners.set(type, new Set());
        }
        listeners.get(type)!.add(handler);
      },
    ),
    removeEventListener: vi.fn(
      (type: string, handler: (event: unknown) => void) => {
        listeners.get(type)?.delete(handler);
      },
    ),
    setPointerCapture: vi.fn((pointerId: number) => {
      capturedPointers.add(pointerId);
    }),
    hasPointerCapture: vi.fn((pointerId: number) =>
      capturedPointers.has(pointerId),
    ),
    releasePointerCapture: vi.fn((pointerId: number) => {
      capturedPointers.delete(pointerId);
    }),
  };

  return {
    element: canvas as unknown as HTMLCanvasElement,
    emit(type: string, eventInit: Record<string, unknown>) {
      const event = {
        preventDefault: vi.fn(),
        ...eventInit,
      };
      for (const handler of listeners.get(type) ?? []) {
        handler(event);
      }
      return event;
    },
  };
}

describe('M2.7 viewport coordinate math', () => {
  const rect: DisplayRect = { left: 100, top: 50, width: 800, height: 600 };

  it('clamps zoom to [MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM] and handles non-finite inputs', () => {
    expect(clampZoom(0.2)).toBe(MIN_CANVAS_ZOOM);
    expect(clampZoom(10)).toBe(MAX_CANVAS_ZOOM);
    expect(clampZoom(2.5)).toBe(2.5);
    expect(clampZoom(Number.NaN)).toBe(DEFAULT_CANVAS_ZOOM);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(DEFAULT_CANVAS_ZOOM);
  });

  it('clamps pan to valid logical viewport boundaries', () => {
    expect(clampViewport({ zoom: 1, panX: 120, panY: 80 })).toEqual(
      DEFAULT_VIEWPORT,
    );

    const zoomed = clampViewport({ zoom: 2, panX: 9999, panY: -50 });
    expect(zoomed).toEqual({
      zoom: 2,
      panX: LOGICAL_CANVAS_WIDTH / 2,
      panY: 0,
    });
  });

  it('keeps the focal logical point stable when zooming at a cursor position', () => {
    const focalX = 100 + 800 * 0.25;
    const focalY = 50 + 600 * 0.75;

    const beforeLogical = screenToLogicalWithViewport(
      focalX,
      focalY,
      rect,
      DEFAULT_VIEWPORT,
    );

    const next = zoomAtPoint(DEFAULT_VIEWPORT, 2, focalX, focalY, rect);
    const afterLogical = screenToLogicalWithViewport(
      focalX,
      focalY,
      rect,
      next,
    );

    expect(afterLogical.x).toBeCloseTo(beforeLogical.x, 5);
    expect(afterLogical.y).toBeCloseTo(beforeLogical.y, 5);
  });

  it('pans by display deltas in the expected direction and clamps at edges', () => {
    const start = { zoom: 2, panX: 300, panY: 225 };
    const panned = panByDisplayDelta(start, 80, 60, rect);
    expect(panned.panX).toBeCloseTo(240, 5);
    expect(panned.panY).toBeCloseTo(180, 5);

    const clampedTopLeft = panByDisplayDelta(start, 5000, 5000, rect);
    expect(clampedTopLeft.panX).toBe(0);
    expect(clampedTopLeft.panY).toBe(0);
  });

  it('round-trips screen <-> logical coordinates under zoom and pan', () => {
    const viewport = { zoom: 2.5, panX: 240, panY: 180 };
    const logical = { x: 420, y: 315 };
    const screen = logicalToScreenWithViewport(
      logical.x,
      logical.y,
      rect,
      viewport,
    );
    const roundTripped = screenToLogicalWithViewport(
      screen.x,
      screen.y,
      rect,
      viewport,
    );
    expect(roundTripped.x).toBeCloseTo(logical.x, 5);
    expect(roundTripped.y).toBeCloseTo(logical.y, 5);
  });
});

describe('M2.7 DrawingEngine, multi-touch, wheel, and resize integration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupEngine() {
    vi.stubGlobal('document', {
      createElement: vi.fn(
        () => createInteractiveMockCanvas(1200, 900).element,
      ),
    });

    const mockDisplay = createInteractiveMockCanvas(800, 600);
    const surface = new CanvasSurface();
    const detach = surface.attach(mockDisplay.element);
    surface.resize(800, 600, 1);
    const engine = new DrawingEngine({ surface });
    return { mockDisplay, surface, engine, detach };
  }

  it('maps strokes drawn while zoomed and panned accurately into canonical [0, 1] operations without creating history entries on zoom', () => {
    const { engine, detach } = setupEngine();

    // Zoom 2x centered on canvas => visible logical region is [300..900] x [225..675]
    engine.zoomAt(2, 400, 300);
    expect(engine.getViewport()).toEqual({ zoom: 2, panX: 300, panY: 225 });
    expect(engine.getHistoryAvailability()).toEqual({
      canUndo: false,
      canRedo: false,
    });

    // Draw at client (400, 300) -> center of logical canvas (600, 450) -> normalized (0.5, 0.5)
    expect(engine.beginStroke(1, 400, 300)).toBe(true);
    expect(engine.extendStroke(1, [{ clientX: 600, clientY: 450 }])).toBe(true);
    expect(engine.endStroke(1)).toBe(true);

    const ops = engine.getOperations();
    expect(ops).toHaveLength(1);
    const stroke = ops[0]!;
    expect(stroke.type).toBe('stroke');
    if (stroke.type === 'stroke') {
      expect(stroke.points[0]!.x).toBeCloseTo(0.5, 5);
      expect(stroke.points[0]!.y).toBeCloseTo(0.5, 5);
      expect(stroke.points[1]!.x).toBeCloseTo(0.625, 5);
      expect(stroke.points[1]!.y).toBeCloseTo(0.625, 5);
    }

    // Resetting viewport does not alter operations or history
    engine.resetViewport();
    expect(engine.getViewport()).toEqual(DEFAULT_VIEWPORT);
    expect(engine.getOperations()).toHaveLength(1);
    expect(engine.getHistoryAvailability().canUndo).toBe(true);

    engine.destroy();
    detach();
  });

  it('cancels an accidental 1-finger touch stroke when a 2nd finger touches down and prevents stray strokes until all fingers lift', () => {
    const { mockDisplay, engine, detach } = setupEngine();
    const unbind = bindDrawingPointerEvents(mockDisplay.element, engine);

    // 1st finger touches down and starts stroke
    mockDisplay.emit('pointerdown', {
      pointerId: 101,
      pointerType: 'touch',
      clientX: 200,
      clientY: 200,
    });
    expect(engine.isStrokeActive()).toBe(true);

    // 2nd finger touches down -> must cancel active stroke cleanly and enter pinch/pan mode
    mockDisplay.emit('pointerdown', {
      pointerId: 102,
      pointerType: 'touch',
      clientX: 400,
      clientY: 200,
    });
    expect(engine.isStrokeActive()).toBe(false);
    expect(engine.getOperations()).toHaveLength(0);

    // Spread fingers apart to pinch-zoom in (distance 200 -> 400)
    mockDisplay.emit('pointermove', {
      pointerId: 101,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
    });
    mockDisplay.emit('pointermove', {
      pointerId: 102,
      pointerType: 'touch',
      clientX: 500,
      clientY: 200,
    });
    expect(engine.getViewport().zoom).toBeGreaterThan(1);
    expect(engine.getOperations()).toHaveLength(0);

    // Lift 2nd finger while 1st finger moves -> must NOT draw a stray stroke
    mockDisplay.emit('pointerup', {
      pointerId: 102,
      pointerType: 'touch',
      clientX: 500,
      clientY: 200,
    });
    mockDisplay.emit('pointermove', {
      pointerId: 101,
      pointerType: 'touch',
      clientX: 150,
      clientY: 250,
    });
    expect(engine.isStrokeActive()).toBe(false);
    expect(engine.getOperations()).toHaveLength(0);

    // Lift final finger, then start a new 1-finger stroke -> draws normally
    mockDisplay.emit('pointerup', {
      pointerId: 101,
      pointerType: 'touch',
      clientX: 150,
      clientY: 250,
    });
    mockDisplay.emit('pointerdown', {
      pointerId: 103,
      pointerType: 'touch',
      clientX: 300,
      clientY: 300,
    });
    expect(engine.isStrokeActive()).toBe(true);
    mockDisplay.emit('pointerup', {
      pointerId: 103,
      pointerType: 'touch',
      clientX: 300,
      clientY: 300,
    });
    expect(engine.getOperations()).toHaveLength(1);

    unbind();
    engine.destroy();
    detach();
  });

  it('supports wheel zoom anchored at cursor and preserves viewport clamping across resize/orientation changes', () => {
    const { mockDisplay, engine, detach } = setupEngine();
    const unbind = bindDrawingPointerEvents(mockDisplay.element, engine);

    mockDisplay.emit('wheel', {
      deltaY: -200,
      clientX: 400,
      clientY: 300,
    });
    const zoomed = engine.getViewport();
    expect(zoomed.zoom).toBeGreaterThan(1);

    // Simulate portrait resize (narrower viewport)
    engine.resize(360, 270, 2);
    const afterResize = engine.getViewport();
    expect(afterResize.zoom).toBe(zoomed.zoom);
    expect(afterResize.panX).toBeGreaterThanOrEqual(0);
    expect(afterResize.panX).toBeLessThanOrEqual(
      LOGICAL_CANVAS_WIDTH * (1 - 1 / afterResize.zoom),
    );
    expect(afterResize.panY).toBeGreaterThanOrEqual(0);
    expect(afterResize.panY).toBeLessThanOrEqual(
      LOGICAL_CANVAS_HEIGHT * (1 - 1 / afterResize.zoom),
    );

    unbind();
    engine.destroy();
    detach();
  });
});
