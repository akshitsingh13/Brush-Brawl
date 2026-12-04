import {
  DEFAULT_BRUSH_COLOR,
  DEFAULT_BRUSH_OPACITY,
  DEFAULT_BRUSH_SIZE,
  DEFAULT_SHAPE_MODE,
  DEFAULT_SHAPE_THICKNESS,
  MAX_BRUSH_OPACITY,
  MAX_BRUSH_SIZE,
  MIN_BRUSH_OPACITY,
  MIN_BRUSH_SIZE,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine.js';
import { bindDrawingPointerEvents } from '../src/features/drawing/hooks/useDrawingEngine.js';
import {
  clampBrushOpacity,
  clampBrushSize,
  normalizeBrushColor,
} from '../src/features/drawing/tools/brush.js';

function createMock2dContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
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
  const capturedPointers = new Set<number>();

  const canvas = {
    width: 0,
    height: 0,
    clientWidth: cssWidth,
    clientHeight: cssHeight,
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({
      left: 100,
      top: 50,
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
    setPointerCapture: vi.fn((id: number) => {
      capturedPointers.add(id);
    }),
    releasePointerCapture: vi.fn((id: number) => {
      capturedPointers.delete(id);
    }),
    hasPointerCapture: vi.fn((id: number) => capturedPointers.has(id)),
    emit(type: string, event: Partial<PointerEvent>) {
      const fullEvent = {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        clientX: 100,
        clientY: 50,
        preventDefault: vi.fn(),
        ...event,
      } as unknown as PointerEvent;
      for (const fn of listeners.get(type) ?? []) {
        fn(fullEvent);
      }
      return fullEvent;
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };

  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    mock: canvas,
    ctx,
    capturedPointers,
  };
}

describe('M2.2 DrawingEngine & Pointer Events', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupEngine() {
    const offscreen = createInteractiveMockCanvas(1200, 900);
    const display = createInteractiveMockCanvas(600, 450);

    vi.stubGlobal('document', {
      createElement: vi.fn(() => offscreen.canvas),
    });
    vi.stubGlobal('window', {
      devicePixelRatio: 1,
    });

    const surface = new CanvasSurface();
    const detach = surface.attach(display.canvas);
    const engine = new DrawingEngine({ surface });
    const unbind = bindDrawingPointerEvents(display.canvas, engine);

    return { offscreen, display, surface, engine, detach, unbind };
  }

  it('draws a dot on tap (pointerdown -> pointerup), captures and releases pointer, and maps to 1200x900', () => {
    const { offscreen, display, engine, unbind, detach } = setupEngine();

    // Display rect is left=100, top=50, width=600, height=450 -> center (400, 275) maps to (600, 450)
    const downEvt = display.mock.emit('pointerdown', {
      pointerId: 7,
      pointerType: 'mouse',
      button: 0,
      clientX: 400,
      clientY: 275,
    });

    expect(downEvt.preventDefault).toHaveBeenCalledTimes(1);
    expect(engine.isStrokeActive()).toBe(true);
    expect(engine.getActivePointerId()).toBe(7);
    expect(display.mock.setPointerCapture).toHaveBeenCalledWith(7);
    expect(offscreen.ctx.arc).toHaveBeenCalledWith(600, 450, 3, 0, Math.PI * 2);
    expect(offscreen.ctx.fill).toHaveBeenCalledTimes(1);

    display.mock.emit('pointerup', {
      pointerId: 7,
      clientX: 400,
      clientY: 275,
    });

    expect(engine.isStrokeActive()).toBe(false);
    expect(engine.getActivePointerId()).toBeNull();
    expect(display.mock.releasePointerCapture).toHaveBeenCalledWith(7);

    unbind();
    detach();
    engine.destroy();
  });

  it('extends smooth continuous strokes on fast movement, handles coalesced events and fallback', () => {
    const { offscreen, display, engine, unbind, detach } = setupEngine();

    display.mock.emit('pointerdown', {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 100,
      clientY: 50,
    });

    // Coalesced samples
    display.mock.emit('pointermove', {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 300,
      clientY: 200,
      getCoalescedEvents: () =>
        [
          { clientX: 200, clientY: 125 },
          { clientX: 300, clientY: 200 },
        ] as unknown as PointerEvent[],
    });

    expect(engine.getActivePointCount()).toBe(3);
    expect(offscreen.ctx.quadraticCurveTo).toHaveBeenCalledTimes(2);

    // Fallback when getCoalescedEvents returns empty or is absent
    display.mock.emit('pointermove', {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 500,
      clientY: 350,
    });
    expect(engine.getActivePointCount()).toBe(4);
    expect(offscreen.ctx.quadraticCurveTo).toHaveBeenCalledTimes(3);

    display.mock.emit('pointerup', {
      pointerId: 1,
      clientX: 500,
      clientY: 350,
    });
    expect(offscreen.ctx.lineTo).toHaveBeenCalledWith(800, 600);
    expect(engine.isStrokeActive()).toBe(false);

    unbind();
    detach();
    engine.destroy();
  });

  it('ignores unsupported mouse buttons, invalid coordinates, and secondary pointers during an active stroke', () => {
    const { display, engine, unbind, detach } = setupEngine();

    // Right-click ignored
    display.mock.emit('pointerdown', {
      pointerId: 1,
      pointerType: 'mouse',
      button: 2,
      clientX: 200,
      clientY: 150,
    });
    expect(engine.isStrokeActive()).toBe(false);

    // NaN coordinates ignored
    display.mock.emit('pointerdown', {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: Number.NaN,
      clientY: 150,
    });
    expect(engine.isStrokeActive()).toBe(false);

    // Primary pen pointer begins stroke
    display.mock.emit('pointerdown', {
      pointerId: 10,
      pointerType: 'pen',
      clientX: 200,
      clientY: 150,
    });
    expect(engine.getActivePointerId()).toBe(10);

    // Second pointer cannot hijack or end the active stroke
    display.mock.emit('pointerdown', {
      pointerId: 20,
      pointerType: 'touch',
      clientX: 300,
      clientY: 200,
    });
    display.mock.emit('pointermove', {
      pointerId: 20,
      pointerType: 'touch',
      clientX: 350,
      clientY: 250,
    });
    display.mock.emit('pointerup', {
      pointerId: 20,
      pointerType: 'touch',
      clientX: 350,
      clientY: 250,
    });
    expect(engine.getActivePointerId()).toBe(10);
    expect(engine.getActivePointCount()).toBe(1);

    unbind();
    detach();
    engine.destroy();
  });

  it('clears active stroke on pointercancel, lostpointercapture, and unmount cleanup', () => {
    const { display, engine, unbind, detach } = setupEngine();

    // pointercancel
    display.mock.emit('pointerdown', {
      pointerId: 5,
      clientX: 200,
      clientY: 150,
    });
    expect(engine.isStrokeActive()).toBe(true);
    display.mock.emit('pointercancel', { pointerId: 5 });
    expect(engine.isStrokeActive()).toBe(false);
    expect(display.mock.releasePointerCapture).toHaveBeenCalledWith(5);

    // lostpointercapture
    display.mock.emit('pointerdown', {
      pointerId: 6,
      clientX: 220,
      clientY: 170,
    });
    expect(engine.isStrokeActive()).toBe(true);
    display.mock.emit('lostpointercapture', { pointerId: 6 });
    expect(engine.isStrokeActive()).toBe(false);

    // Unmount cleanup cancels active stroke and removes all listeners
    display.mock.emit('pointerdown', {
      pointerId: 7,
      clientX: 240,
      clientY: 190,
    });
    expect(engine.isStrokeActive()).toBe(true);
    unbind();
    expect(engine.isStrokeActive()).toBe(false);
    expect(display.mock.listenerCount('pointerdown')).toBe(0);
    expect(display.mock.listenerCount('pointermove')).toBe(0);
    expect(display.mock.listenerCount('pointerup')).toBe(0);
    expect(display.mock.listenerCount('pointercancel')).toBe(0);
    expect(display.mock.listenerCount('lostpointercapture')).toBe(0);

    // Further pointer events after unmount do nothing
    display.mock.emit('pointerdown', {
      pointerId: 8,
      clientX: 260,
      clientY: 210,
    });
    expect(engine.isStrokeActive()).toBe(false);

    detach();
    engine.destroy();
  });

  it('validates and clamps colour, size, and opacity, and exposes default brush style', () => {
    expect(normalizeBrushColor('#ABCDEF')).toBe('#abcdef');
    expect(normalizeBrushColor('#f0A')).toBe('#ff00aa');
    expect(normalizeBrushColor('not-a-color')).toBe(DEFAULT_BRUSH_COLOR);
    expect(normalizeBrushColor('rgb(255, 0, 0)')).toBe(DEFAULT_BRUSH_COLOR);

    expect(clampBrushSize(0)).toBe(MIN_BRUSH_SIZE);
    expect(clampBrushSize(999)).toBe(MAX_BRUSH_SIZE);
    expect(clampBrushSize(Number.NaN)).toBe(DEFAULT_BRUSH_SIZE);

    expect(clampBrushOpacity(-10)).toBe(MIN_BRUSH_OPACITY);
    expect(clampBrushOpacity(150)).toBe(MAX_BRUSH_OPACITY);
    expect(clampBrushOpacity(Number.NaN)).toBe(DEFAULT_BRUSH_OPACITY);

    const { engine, detach, unbind } = setupEngine();
    expect(engine.getBrushStyle()).toEqual({
      tool: 'brush',
      color: DEFAULT_BRUSH_COLOR,
      size: DEFAULT_BRUSH_SIZE,
      opacity: DEFAULT_BRUSH_OPACITY,
      shapeMode: DEFAULT_SHAPE_MODE,
      shapeThickness: DEFAULT_SHAPE_THICKNESS,
    });

    const updated = engine.setBrushStyle({
      color: '#ef4444',
      size: 20,
      opacity: 50,
    });
    expect(updated).toEqual({
      tool: 'brush',
      color: '#ef4444',
      size: 20,
      opacity: 50,
      shapeMode: DEFAULT_SHAPE_MODE,
      shapeThickness: DEFAULT_SHAPE_THICKNESS,
    });

    // Invalid updates keep valid fallback or clamp cleanly
    const clamped = engine.setBrushStyle({
      color: 'javascript:alert(1)',
      size: 500,
      opacity: -20,
    });
    expect(clamped).toEqual({
      tool: 'brush',
      color: '#ef4444',
      size: MAX_BRUSH_SIZE,
      opacity: MIN_BRUSH_OPACITY,
      shapeMode: DEFAULT_SHAPE_MODE,
      shapeThickness: DEFAULT_SHAPE_THICKNESS,
    });

    unbind();
    detach();
    engine.destroy();
  });

  it('applies changed settings only to subsequent strokes, routes semi-transparent strokes through preview, and erases with destination-out', () => {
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

    // Start stroke with default 100% opacity, then change style mid-stroke -> active stroke stays 100% on artwork
    engine.beginStroke(1, 200, 150);
    engine.setBrushStyle({
      color: '#ef4444',
      size: 24,
      opacity: 50,
    });
    engine.extendStroke(1, [{ clientX: 300, clientY: 200 }]);
    engine.endStroke(1);

    expect(artwork.ctx.strokeStyle).toBe(DEFAULT_BRUSH_COLOR);
    expect(artwork.ctx.lineWidth).toBe(DEFAULT_BRUSH_SIZE);
    expect(preview.ctx.arc).not.toHaveBeenCalled();

    // Next stroke uses 50% opacity #ef4444 on preview layer and commits at 0.5 alpha
    engine.beginStroke(2, 200, 150);
    engine.extendStroke(2, [{ clientX: 350, clientY: 250 }]);
    expect(preview.ctx.fillStyle).toBe('#ef4444');
    expect(preview.ctx.lineWidth).toBe(24);
    expect(preview.ctx.globalAlpha).toBe(1);
    engine.endStroke(2);
    expect(artwork.ctx.drawImage).toHaveBeenCalledWith(
      preview.canvas,
      0,
      0,
      1200,
      900,
    );

    // Switch to eraser: uses destination-out and current brush size, then restore to brush
    engine.setBrushStyle({ tool: 'eraser', size: 18 });
    engine.beginStroke(3, 250, 200);
    expect(artwork.ctx.globalCompositeOperation).toBe('destination-out');
    expect(artwork.ctx.lineWidth).toBe(18);
    engine.endStroke(3);

    // Subsequent brush stroke renders with source-over
    engine.setBrushStyle({ tool: 'brush', opacity: 100, color: '#3b82f6' });
    engine.beginStroke(4, 250, 200);
    expect(artwork.ctx.globalCompositeOperation).toBe('source-over');
    expect(artwork.ctx.fillStyle).toBe('#3b82f6');
    engine.endStroke(4);

    detach();
    engine.destroy();
  });
});
