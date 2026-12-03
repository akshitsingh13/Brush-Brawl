import {
  LOGICAL_CANVAS_ASPECT_RATIO,
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  MAX_CANVAS_DPR,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import {
  clampDpr,
  clampLogicalPoint,
  computeDisplayMetrics,
  displayToLogical,
  logicalToDisplay,
} from '../src/features/drawing/canvas/coordinates.js';

function createMockContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    fillStyle: '#ffffff',
    imageSmoothingEnabled: true,
  };
}

function createMockCanvas(cssWidth = 800, cssHeight = 600) {
  const ctx = createMockContext();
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
  };
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    ctx,
  };
}

describe('M2.1 canvas coordinates & DPR utilities', () => {
  it('uses 1200x900 logical dimensions with a 4:3 aspect ratio', () => {
    expect(LOGICAL_CANVAS_WIDTH).toBe(1200);
    expect(LOGICAL_CANVAS_HEIGHT).toBe(900);
    expect(LOGICAL_CANVAS_WIDTH / LOGICAL_CANVAS_HEIGHT).toBeCloseTo(
      LOGICAL_CANVAS_ASPECT_RATIO,
      6,
    );
  });

  it('clamps DPR to [1, MAX_CANVAS_DPR] and handles invalid inputs safely', () => {
    expect(clampDpr(1)).toBe(1);
    expect(clampDpr(1.5)).toBe(1.5);
    expect(clampDpr(2)).toBe(2);
    expect(clampDpr(3)).toBe(MAX_CANVAS_DPR);
    expect(clampDpr(4, 2)).toBe(2);
    expect(clampDpr(0)).toBe(1);
    expect(clampDpr(-2)).toBe(1);
    expect(clampDpr(Number.NaN)).toBe(1);
  });

  it('computes backing-store metrics independently from logical dimensions', () => {
    const metrics = computeDisplayMetrics(600, 450, 3);
    expect(metrics.cssWidth).toBe(600);
    expect(metrics.cssHeight).toBe(450);
    expect(metrics.dpr).toBe(2);
    expect(metrics.backingWidth).toBe(1200);
    expect(metrics.backingHeight).toBe(900);
    expect(metrics.scaleX).toBeCloseTo(0.5);
    expect(metrics.scaleY).toBeCloseTo(0.5);
  });

  it('maps between CSS display coordinates and 1200x900 logical coordinates', () => {
    const rect = { left: 100, top: 40, width: 600, height: 450 };

    const topLeft = displayToLogical(100, 40, rect);
    expect(topLeft).toEqual({ x: 0, y: 0 });

    const center = displayToLogical(400, 265, rect);
    expect(center).toEqual({ x: 600, y: 450 });

    const bottomRight = displayToLogical(700, 490, rect);
    expect(bottomRight).toEqual({ x: 1200, y: 900 });

    const roundTrip = logicalToDisplay(center.x, center.y, rect);
    expect(roundTrip).toEqual({ x: 400, y: 265 });

    expect(clampLogicalPoint({ x: -15, y: 1200 })).toEqual({ x: 0, y: 900 });
  });
});

describe('M2.1 CanvasSurface', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('initializes offscreen 1200x900 surface, preserves content across resizes, and cleans up cleanly', () => {
    const offscreen = createMockCanvas(1200, 900);
    const display = createMockCanvas(800, 600);

    vi.stubGlobal('document', {
      createElement: vi.fn(() => offscreen.canvas),
    });
    vi.stubGlobal('window', {
      devicePixelRatio: 3,
    });

    const surface = new CanvasSurface();
    expect(surface.getLogicalDimensions()).toEqual({
      width: 1200,
      height: 900,
    });

    const detach = surface.attach(display.canvas);
    expect(offscreen.canvas.width).toBe(1200);
    expect(offscreen.canvas.height).toBe(900);

    // Backing store respects clamped DPR = 2
    expect(display.canvas.width).toBe(1600);
    expect(display.canvas.height).toBe(1200);
    expect(display.ctx.drawImage).toHaveBeenCalledWith(
      offscreen.canvas,
      0,
      0,
      1200,
      900,
      0,
      0,
      1600,
      1200,
    );

    // Resizing display canvas preserves logical 1200x900 offscreen dimensions and re-composites
    surface.resize(400, 300, 1.5);
    expect(offscreen.canvas.width).toBe(1200);
    expect(offscreen.canvas.height).toBe(900);
    expect(display.canvas.width).toBe(600);
    expect(display.canvas.height).toBe(450);
    expect(display.ctx.drawImage).toHaveBeenLastCalledWith(
      offscreen.canvas,
      0,
      0,
      1200,
      900,
      0,
      0,
      600,
      450,
    );

    // Client coordinate mapping uses live display rect
    const logicalCenter = surface.clientToLogical(500, 350);
    expect(logicalCenter).toEqual({ x: 600, y: 450 });

    // Detach and destroy are idempotent
    detach();
    detach();
    surface.destroy();
    expect(surface.getArtworkContext()).toBeNull();
    expect(surface.clientToLogical(200, 200)).toBeNull();
  });
});
