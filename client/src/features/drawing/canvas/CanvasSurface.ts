import {
  DEFAULT_CANVAS_BACKGROUND,
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  MAX_CANVAS_DPR,
} from '@draw-battle/shared';
import {
  computeDisplayMetrics,
  displayToLogical,
  type DisplayMetrics,
  type LogicalDimensions,
  type LogicalPoint,
} from './coordinates';

export interface CanvasSurfaceOptions {
  logicalWidth?: number;
  logicalHeight?: number;
  maxDpr?: number;
  backgroundColor?: string;
}

/**
 * Framework-independent HTML5 2D Canvas surface controller.
 *
 * Maintains a canonical offscreen logical artwork canvas (1200x900 by default)
 * and composites it onto a responsive display canvas without losing or distorting
 * artwork across CSS resizes or DPR changes.
 */
export class CanvasSurface {
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly maxDpr: number;
  readonly backgroundColor: string;

  private artworkCanvas: HTMLCanvasElement | null = null;
  private artworkCtx: CanvasRenderingContext2D | null = null;
  private displayCanvas: HTMLCanvasElement | null = null;
  private displayCtx: CanvasRenderingContext2D | null = null;
  private metrics: DisplayMetrics;
  private destroyed = false;

  constructor(options: CanvasSurfaceOptions = {}) {
    this.logicalWidth = options.logicalWidth ?? LOGICAL_CANVAS_WIDTH;
    this.logicalHeight = options.logicalHeight ?? LOGICAL_CANVAS_HEIGHT;
    this.maxDpr = options.maxDpr ?? MAX_CANVAS_DPR;
    this.backgroundColor = options.backgroundColor ?? DEFAULT_CANVAS_BACKGROUND;
    this.metrics = computeDisplayMetrics(
      this.logicalWidth,
      this.logicalHeight,
      1,
      this.logicalWidth,
      this.logicalHeight,
      this.maxDpr,
    );
  }

  private ensureArtworkSurface(): void {
    if (this.destroyed || this.artworkCanvas) {
      return;
    }
    if (typeof document === 'undefined') {
      return;
    }
    const offscreen = document.createElement('canvas');
    offscreen.width = this.logicalWidth;
    offscreen.height = this.logicalHeight;
    this.artworkCanvas = offscreen;
    this.artworkCtx = offscreen.getContext('2d');
  }

  /**
   * Attaches this surface to a visible display <canvas> element and performs initial sizing/render.
   * Returns a detach cleanup function.
   */
  attach(displayCanvas: HTMLCanvasElement): () => void {
    if (this.destroyed) {
      return () => {};
    }

    this.ensureArtworkSurface();
    this.displayCanvas = displayCanvas;
    this.displayCtx = displayCanvas.getContext('2d');

    const rect = displayCanvas.getBoundingClientRect();
    const initialWidth =
      rect.width > 0
        ? rect.width
        : displayCanvas.clientWidth || this.logicalWidth;
    const initialHeight =
      rect.height > 0
        ? rect.height
        : displayCanvas.clientHeight || this.logicalHeight;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;

    this.resize(initialWidth, initialHeight, dpr);

    return () => {
      if (this.displayCanvas === displayCanvas) {
        this.displayCanvas = null;
        this.displayCtx = null;
      }
    };
  }

  /**
   * Updates the display canvas backing store for the given CSS size and DPR,
   * then re-renders the canonical logical artwork without mutating logical coordinates.
   */
  resize(
    cssWidth: number,
    cssHeight: number,
    rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1,
  ): DisplayMetrics {
    this.metrics = computeDisplayMetrics(
      cssWidth,
      cssHeight,
      rawDpr,
      this.logicalWidth,
      this.logicalHeight,
      this.maxDpr,
    );

    if (this.displayCanvas && !this.destroyed) {
      if (this.displayCanvas.width !== this.metrics.backingWidth) {
        this.displayCanvas.width = this.metrics.backingWidth;
      }
      if (this.displayCanvas.height !== this.metrics.backingHeight) {
        this.displayCanvas.height = this.metrics.backingHeight;
      }
      this.render();
    }

    return this.metrics;
  }

  /**
   * Composites the background and canonical logical artwork layer onto the display canvas.
   */
  render(): void {
    if (this.destroyed || !this.displayCanvas || !this.displayCtx) {
      return;
    }
    this.ensureArtworkSurface();

    const ctx = this.displayCtx;
    const { backingWidth, backingHeight } = this.metrics;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, backingWidth, backingHeight);
    ctx.fillStyle = this.backgroundColor;
    ctx.fillRect(0, 0, backingWidth, backingHeight);

    if (this.artworkCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        this.artworkCanvas,
        0,
        0,
        this.logicalWidth,
        this.logicalHeight,
        0,
        0,
        backingWidth,
        backingHeight,
      );
    }
    ctx.restore();
  }

  getLogicalDimensions(): LogicalDimensions {
    return {
      width: this.logicalWidth,
      height: this.logicalHeight,
    };
  }

  getDisplayMetrics(): DisplayMetrics {
    return this.metrics;
  }

  /**
   * Exposes the canonical 1200x900 2D context for rendering into the logical artwork layer.
   */
  getArtworkContext(): CanvasRenderingContext2D | null {
    if (this.destroyed) {
      return null;
    }
    this.ensureArtworkSurface();
    return this.artworkCtx;
  }

  /**
   * Maps browser client coordinates onto the canonical logical canvas coordinate system.
   */
  clientToLogical(clientX: number, clientY: number): LogicalPoint | null {
    if (!this.displayCanvas || this.destroyed) {
      return null;
    }
    const rect = this.displayCanvas.getBoundingClientRect();
    return displayToLogical(
      clientX,
      clientY,
      rect,
      this.logicalWidth,
      this.logicalHeight,
    );
  }

  /**
   * Releases display and offscreen canvas references.
   */
  destroy(): void {
    this.destroyed = true;
    this.displayCanvas = null;
    this.displayCtx = null;
    this.artworkCanvas = null;
    this.artworkCtx = null;
  }
}
