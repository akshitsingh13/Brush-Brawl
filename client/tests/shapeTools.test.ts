import {
  DEFAULT_SHAPE_THICKNESS,
  MAX_SHAPE_THICKNESS,
  MIN_SHAPE_THICKNESS,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine.js';
import { bindDrawingPointerEvents } from '../src/features/drawing/hooks/useDrawingEngine.js';
import {
  clampShapeThickness,
  normalizeShapeMode,
} from '../src/features/drawing/tools/brush.js';
import {
  computeCircleGeometry,
  normalizeRectangleBounds,
} from '../src/features/drawing/tools/shapes.js';

function createMock2dContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    stroke: vi.fn(),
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

function createInteractiveMockCanvas(cssWidth = 600, cssHeight = 450) {
  const ctx = createMock2dContext();
  const listeners = new Map<string, Set<(event: PointerEvent) => void>>();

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
    addEventListener: vi.fn(
      (type: string, fn: (event: PointerEvent) => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
    ),
    removeEventListener: vi.fn(
      (type: string, fn: (event: PointerEvent) => void) => {
        listeners.get(type)?.delete(fn);
      },
    ),
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    hasPointerCapture: vi.fn(() => false),
    emit(type: string, event: Partial<PointerEvent>) {
      const fullEvent = {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        clientX: 0,
        clientY: 0,
        preventDefault: vi.fn(),
        ...event,
      } as unknown as PointerEvent;
      for (const fn of listeners.get(type) ?? []) {
        fn(fullEvent);
      }
      return fullEvent;
    },
  };

  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    mock: canvas,
    ctx,
  };
}

describe('M2.4 shape geometry helpers', () => {
  it('normalizes rectangle bounds across all four drag directions and zero-size cases', () => {
    expect(
      normalizeRectangleBounds({ x: 100, y: 100 }, { x: 300, y: 250 }),
    ).toEqual({ x: 100, y: 100, width: 200, height: 150 });

    expect(
      normalizeRectangleBounds({ x: 300, y: 250 }, { x: 100, y: 100 }),
    ).toEqual({ x: 100, y: 100, width: 200, height: 150 });

    expect(
      normalizeRectangleBounds({ x: 300, y: 100 }, { x: 100, y: 250 }),
    ).toEqual({ x: 100, y: 100, width: 200, height: 150 });

    expect(
      normalizeRectangleBounds({ x: 100, y: 250 }, { x: 300, y: 100 }),
    ).toEqual({ x: 100, y: 100, width: 200, height: 150 });

    expect(
      normalizeRectangleBounds({ x: 150, y: 150 }, { x: 150, y: 200 }),
    ).toEqual({ x: 150, y: 150, width: 0, height: 50 });
  });

  it('computes centre-and-radius circle geometry including zero-radius', () => {
    expect(
      computeCircleGeometry({ x: 600, y: 450 }, { x: 630, y: 490 }),
    ).toEqual({
      cx: 600,
      cy: 450,
      radius: 50,
    });
    expect(
      computeCircleGeometry({ x: 200, y: 200 }, { x: 200, y: 200 }),
    ).toEqual({
      cx: 200,
      cy: 200,
      radius: 0,
    });
  });
});

describe('M2.4 DrawingEngine shape tools', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupEngine() {
    const artwork = createInteractiveMockCanvas(1200, 900);
    const preview = createInteractiveMockCanvas(1200, 900);
    const display = createInteractiveMockCanvas(600, 450);

    let createCount = 0;
    vi.stubGlobal('document', {
      createElement: vi.fn(() => {
        createCount += 1;
        return createCount === 1 ? artwork.canvas : preview.canvas;
      }),
    });
    vi.stubGlobal('window', {
      devicePixelRatio: 1,
    });

    const surface = new CanvasSurface();
    const detach = surface.attach(display.canvas);
    const engine = new DrawingEngine({ surface });
    const unbind = bindDrawingPointerEvents(display.canvas, engine);

    return { artwork, preview, display, surface, engine, detach, unbind };
  }

  it('previews Line on preview layer without accumulating, then commits exactly once on pointerup', () => {
    const { artwork, preview, engine, detach, unbind } = setupEngine();

    engine.setBrushStyle({
      tool: 'line',
      color: '#3b82f6',
      size: 10,
      opacity: 50,
    });

    engine.beginStroke(1, 100, 100); // logical (200, 200)
    expect(artwork.ctx.drawImage).not.toHaveBeenCalled();

    engine.extendStroke(1, [{ clientX: 200, clientY: 150 }]); // logical (400, 300)
    engine.extendStroke(1, [{ clientX: 300, clientY: 200 }]); // logical (600, 400)

    // Preview was cleared before each extendStroke redraw and artwork layer remained untouched
    expect(preview.ctx.clearRect).toHaveBeenCalledTimes(2);
    expect(preview.ctx.lineTo).toHaveBeenLastCalledWith(600, 400);
    expect(artwork.ctx.drawImage).not.toHaveBeenCalled();

    engine.endStroke(1);
    expect(artwork.ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(artwork.ctx.globalAlpha).toBe(0.5);

    unbind();
    detach();
    engine.destroy();
  });

  it('draws stroked Rectangle in reverse drag direction and handles zero-size click', () => {
    const { artwork, preview, engine, detach, unbind } = setupEngine();

    engine.setBrushStyle({
      tool: 'rectangle',
      color: '#ef4444',
      shapeMode: 'outline',
      shapeThickness: 12,
    });

    // Reverse drag: (300, 200) -> (100, 100) in CSS => (600, 400) -> (200, 200) in logical
    engine.beginStroke(1, 300, 200);
    engine.extendStroke(1, [{ clientX: 100, clientY: 100 }]);
    expect(preview.ctx.strokeRect).toHaveBeenLastCalledWith(200, 200, 400, 200);
    expect(preview.ctx.lineWidth).toBe(12);
    expect(preview.ctx.fillRect).not.toHaveBeenCalled();
    engine.endStroke(1);
    expect(artwork.ctx.drawImage).toHaveBeenCalledTimes(1);

    // Zero-size click renders a dot instead of an empty rect
    engine.beginStroke(2, 150, 150);
    engine.endStroke(2);
    expect(preview.ctx.arc).toHaveBeenCalledWith(300, 300, 6, 0, Math.PI * 2);

    unbind();
    detach();
    engine.destroy();
  });

  it('draws Circle from centre and radius, discards preview on cancel/lostcapture, and preserves brush/eraser', () => {
    const { artwork, preview, display, engine, detach, unbind } = setupEngine();

    engine.setBrushStyle({ tool: 'circle', color: '#10b981', size: 6 });

    // Centre (300, 225) CSS -> (600, 450) logical; edge (330, 265) CSS -> (660, 530) logical => radius = 100
    engine.beginStroke(1, 300, 225);
    engine.extendStroke(1, [{ clientX: 330, clientY: 265 }]);
    expect(preview.ctx.arc).toHaveBeenLastCalledWith(
      600,
      450,
      100,
      0,
      Math.PI * 2,
    );
    engine.endStroke(1);
    expect(artwork.ctx.drawImage).toHaveBeenCalledTimes(1);

    // Pointer cancel discards preview without committing to artwork
    display.mock.emit('pointerdown', {
      pointerId: 2,
      clientX: 100,
      clientY: 100,
    });
    display.mock.emit('pointermove', {
      pointerId: 2,
      clientX: 200,
      clientY: 200,
    });
    display.mock.emit('pointercancel', { pointerId: 2 });
    expect(artwork.ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(engine.isStrokeActive()).toBe(false);

    // Lost pointer capture also discards preview cleanly
    display.mock.emit('pointerdown', {
      pointerId: 3,
      clientX: 100,
      clientY: 100,
    });
    display.mock.emit('pointermove', {
      pointerId: 3,
      clientX: 220,
      clientY: 200,
    });
    display.mock.emit('lostpointercapture', { pointerId: 3 });
    expect(artwork.ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(engine.isStrokeActive()).toBe(false);

    // Switching back to brush and eraser works normally
    engine.setBrushStyle({ tool: 'brush', color: '#242238', opacity: 100 });
    engine.beginStroke(4, 150, 150);
    expect(artwork.ctx.globalCompositeOperation).toBe('source-over');
    engine.endStroke(4);

    engine.setBrushStyle({ tool: 'eraser' });
    engine.beginStroke(5, 150, 150);
    expect(artwork.ctx.globalCompositeOperation).toBe('destination-out');
    engine.endStroke(5);

    unbind();
    detach();
    engine.destroy();
  });

  it('supports outline, fill, and both modes for Rectangle and Circle, keeps Line stroke-only, and isolates shapeThickness from brush size', () => {
    expect(clampShapeThickness(0)).toBe(MIN_SHAPE_THICKNESS);
    expect(clampShapeThickness(999)).toBe(MAX_SHAPE_THICKNESS);
    expect(clampShapeThickness(Number.NaN)).toBe(DEFAULT_SHAPE_THICKNESS);
    expect(normalizeShapeMode('both')).toBe('both');
    expect(normalizeShapeMode('invalid')).toBe('outline');

    const { artwork, preview, engine, detach, unbind } = setupEngine();

    // Changing shapeThickness does not affect brush size, and changing brush size does not affect shapeThickness
    engine.setBrushStyle({ size: 18, shapeThickness: 10 });
    expect(engine.getBrushStyle().size).toBe(18);
    expect(engine.getBrushStyle().shapeThickness).toBe(10);

    // Line stays stroke-only using brush size (18), ignoring fill mode and shapeThickness (10)
    engine.setBrushStyle({ tool: 'line', shapeMode: 'fill' });
    engine.beginStroke(1, 50, 50);
    engine.extendStroke(1, [{ clientX: 150, clientY: 150 }]);
    expect(preview.ctx.lineWidth).toBe(18);
    expect(preview.ctx.fillRect).not.toHaveBeenCalled();
    engine.endStroke(1);

    // Rectangle fill mode: fills only, no strokeRect
    engine.setBrushStyle({ tool: 'rectangle', shapeMode: 'fill', opacity: 50 });
    engine.beginStroke(2, 100, 100);
    engine.extendStroke(2, [{ clientX: 200, clientY: 200 }]);
    expect(preview.ctx.fillRect).toHaveBeenLastCalledWith(200, 200, 200, 200);
    expect(preview.ctx.strokeRect).not.toHaveBeenCalled();
    // Changing shapeMode mid-gesture does not alter active gesture
    engine.setBrushStyle({ shapeMode: 'both', shapeThickness: 24 });
    engine.endStroke(2);
    expect(artwork.ctx.globalAlpha).toBe(0.5);

    // Circle both mode: fills and strokes using captured shapeThickness (24)
    engine.setBrushStyle({ tool: 'circle', opacity: 100 });
    engine.beginStroke(3, 300, 225);
    engine.extendStroke(3, [{ clientX: 330, clientY: 265 }]);
    expect(preview.ctx.fill).toHaveBeenCalled();
    expect(preview.ctx.stroke).toHaveBeenCalled();
    expect(preview.ctx.lineWidth).toBe(24);
    engine.endStroke(3);

    // Brush size remains 18 when switching back
    engine.setBrushStyle({ tool: 'brush' });
    expect(engine.getBrushStyle().size).toBe(18);
    expect(engine.getBrushStyle().shapeThickness).toBe(24);

    unbind();
    detach();
    engine.destroy();
  });
});
