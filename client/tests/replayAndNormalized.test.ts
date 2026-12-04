import {
  MAX_BRUSH_SIZE,
  MAX_DRAWING_OPERATION_POINTS,
  drawingOperationSchema,
  drawingOperationsArraySchema,
  type DrawingOperation,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import {
  logicalToNormalized,
  normalizedToLogical,
  resampleStrokePoints,
} from '../src/features/drawing/canvas/coordinates.js';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine.js';
import { replayDrawingOperations } from '../src/features/drawing/canvas/replay.js';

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
    getImageData: vi.fn(
      () => ({ data: new Uint8ClampedArray(4) }) as ImageData,
    ),
    putImageData: vi.fn(),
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
    })),
  };
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    ctx,
  };
}

describe('M2.6 normalized coordinates & operation validation', () => {
  it('converts between 1200x900 logical and [0,1] normalized coordinates with boundary clamping', () => {
    expect(logicalToNormalized({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(logicalToNormalized({ x: 600, y: 450 })).toEqual({ x: 0.5, y: 0.5 });
    expect(logicalToNormalized({ x: 1200, y: 900 })).toEqual({ x: 1, y: 1 });
    expect(logicalToNormalized({ x: -50, y: 1500 })).toEqual({ x: 0, y: 1 });

    expect(normalizedToLogical({ x: 0.25, y: 0.5 })).toEqual({
      x: 300,
      y: 450,
    });
    expect(normalizedToLogical({ x: Number.NaN, y: 2 })).toEqual({
      x: 0,
      y: 900,
    });
  });

  it('validates drawing operations and rejects malformed or out-of-bounds payloads', () => {
    const validStroke: DrawingOperation = {
      type: 'stroke',
      sequence: 0,
      tool: 'brush',
      color: '#242238',
      size: 6,
      opacity: 100,
      points: [{ x: 0.1, y: 0.2 }],
    };
    expect(drawingOperationSchema.parse(validStroke)).toEqual(validStroke);

    // Out-of-bounds x > 1
    expect(() =>
      drawingOperationSchema.parse({
        ...validStroke,
        points: [{ x: 1.2, y: 0.5 }],
      }),
    ).toThrow(ZodError);

    // Invalid colour string
    expect(() =>
      drawingOperationSchema.parse({
        ...validStroke,
        color: 'red',
      }),
    ).toThrow(ZodError);

    // Excess brush size
    expect(() =>
      drawingOperationSchema.parse({
        ...validStroke,
        size: MAX_BRUSH_SIZE + 1,
      }),
    ).toThrow(ZodError);

    // Empty points array
    expect(() =>
      drawingOperationSchema.parse({
        ...validStroke,
        points: [],
      }),
    ).toThrow(ZodError);
  });
});

describe('M2.6 DrawingEngine operation log & deterministic replay', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupEngine(cssWidth = 600, cssHeight = 450) {
    const artwork = createMockCanvas(1200, 900);
    const preview = createMockCanvas(1200, 900);
    const display = createMockCanvas(cssWidth, cssHeight);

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
    const engine = new DrawingEngine({ surface });

    return { artwork, preview, display, surface, engine, detach };
  }

  it('produces display-independent normalized operations and keeps them in sync with undo/redo/clear', () => {
    const { engine, detach } = setupEngine(600, 450);

    // Brush stroke from center (300, 225) -> normalized (0.5, 0.5)
    engine.beginStroke(1, 300, 225);
    engine.extendStroke(1, [{ clientX: 600, clientY: 450 }]);
    engine.endStroke(1);

    // Cancelled stroke does not enter operations
    engine.beginStroke(2, 100, 100);
    engine.cancelStroke(2);

    // Rectangle shape
    engine.setBrushStyle({
      tool: 'rectangle',
      color: '#ef4444',
      shapeMode: 'both',
      shapeThickness: 8,
      opacity: 50,
    });
    engine.beginStroke(3, 150, 112.5);
    engine.extendStroke(3, [{ clientX: 450, clientY: 337.5 }]);
    engine.endStroke(3);

    expect(engine.getOperations()).toEqual([
      {
        type: 'stroke',
        sequence: 0,
        tool: 'brush',
        color: '#242238',
        size: 6,
        opacity: 100,
        points: [
          { x: 0.5, y: 0.5 },
          { x: 1, y: 1 },
        ],
      },
      {
        type: 'shape',
        sequence: 1,
        tool: 'rectangle',
        color: '#ef4444',
        size: 6,
        opacity: 50,
        shapeMode: 'both',
        shapeThickness: 8,
        start: { x: 0.25, y: 0.25 },
        end: { x: 0.75, y: 0.75 },
      },
    ]);

    // Undo pops the rectangle, redo restores it
    expect(engine.undo()).toBe(true);
    expect(engine.getOperations()).toHaveLength(1);
    expect(engine.redo()).toBe(true);
    expect(engine.getOperations()).toHaveLength(2);

    // Clear appends clear operation
    expect(engine.clear()).toBe(true);
    expect(engine.getOperations()[2]).toEqual({ type: 'clear', sequence: 2 });

    detach();
    engine.destroy();
  });

  it('replays out-of-order operations deterministically by sequence and rejects invalid payloads', () => {
    const { artwork, preview, surface, detach } = setupEngine(300, 225);

    const outOfOrder: DrawingOperation[] = [
      {
        type: 'stroke',
        sequence: 2,
        tool: 'eraser',
        color: '#242238',
        size: 10,
        opacity: 100,
        points: [{ x: 0.5, y: 0.5 }],
      },
      {
        type: 'stroke',
        sequence: 0,
        tool: 'brush',
        color: '#3b82f6',
        size: 12,
        opacity: 50,
        points: [
          { x: 0.25, y: 0.25 },
          { x: 0.75, y: 0.75 },
        ],
      },
      {
        type: 'shape',
        sequence: 1,
        tool: 'circle',
        color: '#ef4444',
        size: 6,
        opacity: 100,
        shapeMode: 'fill',
        shapeThickness: 4,
        start: { x: 0.5, y: 0.5 },
        end: { x: 0.6, y: 0.5 },
      },
    ];

    const replayed = replayDrawingOperations(surface, outOfOrder);
    expect(replayed.map((op) => op.sequence)).toEqual([0, 1, 2]);
    // Semi-transparent stroke 0 routed through preview layer
    expect(preview.ctx.fillStyle).toBe('#3b82f6');
    expect(artwork.ctx.drawImage).toHaveBeenCalledWith(
      preview.canvas,
      0,
      0,
      1200,
      900,
    );
    // Eraser stroke 2 used destination-out
    expect(artwork.ctx.globalCompositeOperation).toBe('destination-out');

    expect(() =>
      drawingOperationsArraySchema.parse([{ type: 'unknown', sequence: 0 }]),
    ).toThrow(ZodError);

    detach();
    surface.destroy();
  });

  it('resamples live strokes exceeding MAX_DRAWING_OPERATION_POINTS (5000) while preserving endpoints, schema validity, and replayability', () => {
    const small = [
      { x: 0, y: 0 },
      { x: 0.5, y: 0.5 },
      { x: 1, y: 1 },
    ];
    expect(resampleStrokePoints(small, MAX_DRAWING_OPERATION_POINTS)).toEqual(
      small,
    );

    const { engine, detach } = setupEngine(600, 450);

    // Generate 5250 distinct pointer samples from (0, 0) -> (600, 450)
    engine.beginStroke(1, 0, 0);
    const totalSamples = 5250;
    const batch = [];
    for (let i = 1; i < totalSamples; i++) {
      const t = i / (totalSamples - 1);
      batch.push({ clientX: t * 600, clientY: t * 450 });
    }
    engine.extendStroke(1, batch);
    engine.endStroke(1);

    const ops = engine.getOperations();
    expect(ops).toHaveLength(1);
    const stroke = ops[0]!;
    expect(stroke.type).toBe('stroke');
    if (stroke.type === 'stroke') {
      expect(stroke.points.length).toBe(MAX_DRAWING_OPERATION_POINTS);
      expect(stroke.points[0]).toEqual({ x: 0, y: 0 });
      expect(stroke.points[stroke.points.length - 1]).toEqual({ x: 1, y: 1 });
    }

    // Passes drawingOperationSchema and survives JSON round-trip into loadOperations()
    expect(() => drawingOperationSchema.parse(stroke)).not.toThrow();
    const serialized = JSON.parse(JSON.stringify(ops)) as unknown;
    const reloaded = engine.loadOperations(serialized);
    expect(reloaded).toHaveLength(1);

    detach();
    engine.destroy();
  });
});
