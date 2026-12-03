import { DEFAULT_BRUSH_COLOR, DEFAULT_BRUSH_SIZE } from '@draw-battle/shared';
import {
  drawBrushCurve,
  drawBrushDot,
  drawBrushSegment,
  type BrushStyle,
} from '../tools/brush';
import { CanvasSurface, type CanvasSurfaceOptions } from './CanvasSurface';
import { clampLogicalPoint, type LogicalPoint } from './coordinates';

export interface DrawingEngineOptions {
  surface?: CanvasSurface;
  surfaceOptions?: CanvasSurfaceOptions;
  brushColor?: string;
  brushSize?: number;
}

export interface PointerSample {
  readonly clientX: number;
  readonly clientY: number;
}

/**
 * Framework-independent drawing engine built on top of CanvasSurface.
 *
 * Manages single-pointer active stroke lifecycle, maps client coordinates
 * into canonical 1200x900 logical space, and renders smooth round brush strokes.
 */
export class DrawingEngine {
  readonly surface: CanvasSurface;
  private readonly brushStyle: BrushStyle;

  private activePointerId: number | null = null;
  private points: LogicalPoint[] = [];
  private lastMidpoint: LogicalPoint | null = null;
  private destroyed = false;

  constructor(options: DrawingEngineOptions = {}) {
    this.surface = options.surface ?? new CanvasSurface(options.surfaceOptions);
    this.brushStyle = {
      color: options.brushColor ?? DEFAULT_BRUSH_COLOR,
      size: options.brushSize ?? DEFAULT_BRUSH_SIZE,
    };
  }

  attach(displayCanvas: HTMLCanvasElement): () => void {
    return this.surface.attach(displayCanvas);
  }

  resize(cssWidth: number, cssHeight: number, rawDpr?: number) {
    return this.surface.resize(cssWidth, cssHeight, rawDpr);
  }

  isStrokeActive(): boolean {
    return this.activePointerId !== null;
  }

  getActivePointerId(): number | null {
    return this.activePointerId;
  }

  getActivePointCount(): number {
    return this.points.length;
  }

  private toClampedLogical(
    clientX: number,
    clientY: number,
  ): LogicalPoint | null {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      return null;
    }
    const logical = this.surface.clientToLogical(clientX, clientY);
    if (!logical) {
      return null;
    }
    const { width, height } = this.surface.getLogicalDimensions();
    return clampLogicalPoint(logical, width, height);
  }

  /**
   * Begins a new stroke if no other pointer is currently active.
   */
  beginStroke(pointerId: number, clientX: number, clientY: number): boolean {
    if (this.destroyed || this.activePointerId !== null) {
      return false;
    }
    const startPoint = this.toClampedLogical(clientX, clientY);
    if (!startPoint) {
      return false;
    }
    const ctx = this.surface.getArtworkContext();
    if (!ctx) {
      return false;
    }

    this.activePointerId = pointerId;
    this.points = [startPoint];
    this.lastMidpoint = startPoint;

    drawBrushDot(ctx, startPoint, this.brushStyle);
    this.surface.render();
    return true;
  }

  /**
   * Extends the active stroke with one or more coalesced pointer samples.
   */
  extendStroke(
    pointerId: number,
    samples: ReadonlyArray<PointerSample>,
  ): boolean {
    if (
      this.destroyed ||
      this.activePointerId !== pointerId ||
      samples.length === 0
    ) {
      return false;
    }
    const ctx = this.surface.getArtworkContext();
    if (!ctx) {
      return false;
    }

    let drewAny = false;
    for (const sample of samples) {
      const nextPoint = this.toClampedLogical(sample.clientX, sample.clientY);
      if (!nextPoint) {
        continue;
      }

      const prevPoint = this.points[this.points.length - 1];
      if (!prevPoint) {
        this.points.push(nextPoint);
        this.lastMidpoint = nextPoint;
        continue;
      }

      if (prevPoint.x === nextPoint.x && prevPoint.y === nextPoint.y) {
        continue;
      }

      const mid: LogicalPoint = {
        x: (prevPoint.x + nextPoint.x) / 2,
        y: (prevPoint.y + nextPoint.y) / 2,
      };
      const curveStart = this.lastMidpoint ?? prevPoint;
      drawBrushCurve(ctx, curveStart, prevPoint, mid, this.brushStyle);

      this.lastMidpoint = mid;
      this.points.push(nextPoint);
      drewAny = true;
    }

    if (drewAny) {
      this.surface.render();
    }
    return drewAny;
  }

  /**
   * Completes the active stroke for the matching pointerId.
   */
  endStroke(pointerId: number): boolean {
    if (this.destroyed || this.activePointerId !== pointerId) {
      return false;
    }

    const ctx = this.surface.getArtworkContext();
    const lastPoint = this.points[this.points.length - 1];
    if (
      ctx &&
      this.points.length >= 2 &&
      lastPoint &&
      this.lastMidpoint &&
      (this.lastMidpoint.x !== lastPoint.x ||
        this.lastMidpoint.y !== lastPoint.y)
    ) {
      drawBrushSegment(ctx, this.lastMidpoint, lastPoint, this.brushStyle);
      this.surface.render();
    }

    this.activePointerId = null;
    this.points = [];
    this.lastMidpoint = null;
    return true;
  }

  /**
   * Safely terminates an active stroke on pointer cancellation, lost capture, or unmount.
   */
  cancelStroke(pointerId?: number): boolean {
    if (this.activePointerId === null) {
      return false;
    }
    if (pointerId !== undefined && this.activePointerId !== pointerId) {
      return false;
    }
    this.activePointerId = null;
    this.points = [];
    this.lastMidpoint = null;
    return true;
  }

  destroy(): void {
    this.cancelStroke();
    this.destroyed = true;
    this.surface.destroy();
  }
}
