import {
  DEFAULT_CANVAS_BACKGROUND,
  DEFAULT_GRID_COLOR,
  DEFAULT_GRID_SPACING,
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  MAX_CANVAS_DPR,
} from '@draw-battle/shared';
import {
  clampViewport,
  computeDisplayMetrics,
  DEFAULT_VIEWPORT,
  panByDisplayDelta,
  screenToLogicalWithViewport,
  zoomAtPoint,
  type DisplayMetrics,
  type DisplayRect,
  type LogicalDimensions,
  type LogicalPoint,
  type ViewportTransform,
} from './coordinates';
import { canvasToPngBlob } from './export';

export interface CanvasSurfaceOptions {
  logicalWidth?: number;
  logicalHeight?: number;
  maxDpr?: number;
  backgroundColor?: string;
  gridVisible?: boolean;
  gridSpacing?: number;
  gridColor?: string;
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
  readonly gridSpacing: number;
  readonly gridColor: string;

  private artworkCanvas: HTMLCanvasElement | null = null;
  private artworkCtx: CanvasRenderingContext2D | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;
  private previewCtx: CanvasRenderingContext2D | null = null;
  private previewAlpha = 1;
  private displayCanvas: HTMLCanvasElement | null = null;
  private displayCtx: CanvasRenderingContext2D | null = null;
  private metrics: DisplayMetrics;
  private viewport: ViewportTransform = { ...DEFAULT_VIEWPORT };
  private gridVisible = false;
  private destroyed = false;

  constructor(options: CanvasSurfaceOptions = {}) {
    this.logicalWidth = options.logicalWidth ?? LOGICAL_CANVAS_WIDTH;
    this.logicalHeight = options.logicalHeight ?? LOGICAL_CANVAS_HEIGHT;
    this.maxDpr = options.maxDpr ?? MAX_CANVAS_DPR;
    this.backgroundColor = options.backgroundColor ?? DEFAULT_CANVAS_BACKGROUND;
    this.gridSpacing =
      options.gridSpacing && options.gridSpacing > 0
        ? options.gridSpacing
        : DEFAULT_GRID_SPACING;
    this.gridColor = options.gridColor ?? DEFAULT_GRID_COLOR;
    this.gridVisible = Boolean(options.gridVisible);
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

  private ensurePreviewSurface(): void {
    if (this.destroyed || this.previewCanvas) {
      return;
    }
    if (typeof document === 'undefined') {
      return;
    }
    const preview = document.createElement('canvas');
    preview.width = this.logicalWidth;
    preview.height = this.logicalHeight;
    this.previewCanvas = preview;
    this.previewCtx = preview.getContext('2d');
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
    this.viewport = clampViewport(
      this.viewport,
      this.logicalWidth,
      this.logicalHeight,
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

    const { zoom, panX, panY } = this.viewport;
    const sourceWidth = this.logicalWidth / zoom;
    const sourceHeight = this.logicalHeight / zoom;

    if (this.artworkCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        this.artworkCanvas,
        panX,
        panY,
        sourceWidth,
        sourceHeight,
        0,
        0,
        backingWidth,
        backingHeight,
      );
    }

    if (this.previewCanvas && this.previewAlpha > 0) {
      ctx.globalAlpha = this.previewAlpha;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        this.previewCanvas,
        panX,
        panY,
        sourceWidth,
        sourceHeight,
        0,
        0,
        backingWidth,
        backingHeight,
      );
    }

    if (this.gridVisible) {
      this.renderGridOverlay(
        ctx,
        backingWidth,
        backingHeight,
        panX,
        panY,
        sourceWidth,
        sourceHeight,
      );
    }
    ctx.restore();
  }

  private renderGridOverlay(
    ctx: CanvasRenderingContext2D,
    backingWidth: number,
    backingHeight: number,
    panX: number,
    panY: number,
    sourceWidth: number,
    sourceHeight: number,
  ): void {
    if (sourceWidth <= 0 || sourceHeight <= 0) {
      return;
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = this.gridColor;
    ctx.lineWidth = Math.max(1, this.metrics.dpr * 0.75);
    ctx.beginPath();

    const startCol = Math.ceil(panX / this.gridSpacing);
    const endCol = Math.floor((panX + sourceWidth) / this.gridSpacing);
    for (let col = startCol; col <= endCol; col++) {
      const gx = col * this.gridSpacing;
      if (gx <= 0 || gx >= this.logicalWidth) {
        continue;
      }
      const sx = ((gx - panX) / sourceWidth) * backingWidth;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, backingHeight);
    }

    const startRow = Math.ceil(panY / this.gridSpacing);
    const endRow = Math.floor((panY + sourceHeight) / this.gridSpacing);
    for (let row = startRow; row <= endRow; row++) {
      const gy = row * this.gridSpacing;
      if (gy <= 0 || gy >= this.logicalHeight) {
        continue;
      }
      const sy = ((gy - panY) / sourceHeight) * backingHeight;
      ctx.moveTo(0, sy);
      ctx.lineTo(backingWidth, sy);
    }

    ctx.stroke();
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
   * Exposes the 1200x900 offscreen preview context for active strokes rendered with uniform opacity.
   */
  getPreviewContext(): CanvasRenderingContext2D | null {
    if (this.destroyed) {
      return null;
    }
    this.ensurePreviewSurface();
    return this.previewCtx;
  }

  setPreviewAlpha(alpha: number): void {
    this.previewAlpha = Number.isFinite(alpha)
      ? Math.min(Math.max(alpha, 0), 1)
      : 1;
  }

  clearPreview(): void {
    if (this.previewCtx) {
      this.previewCtx.save();
      this.previewCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.previewCtx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
      this.previewCtx.restore();
    }
    this.previewAlpha = 1;
  }

  capturePreviewSnapshot(): { imageData: ImageData; alpha: number } | null {
    if (this.destroyed || !this.previewCtx) {
      return null;
    }
    if (typeof this.previewCtx.getImageData !== 'function') {
      return null;
    }
    return {
      imageData: this.previewCtx.getImageData(
        0,
        0,
        this.logicalWidth,
        this.logicalHeight,
      ),
      alpha: this.previewAlpha,
    };
  }

  restorePreviewSnapshot(snapshot: {
    imageData: ImageData;
    alpha: number;
  }): boolean {
    if (this.destroyed) {
      return false;
    }
    this.ensurePreviewSurface();
    if (
      !this.previewCtx ||
      typeof this.previewCtx.putImageData !== 'function'
    ) {
      return false;
    }
    this.previewCtx.save();
    this.previewCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.previewCtx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    this.previewCtx.putImageData(snapshot.imageData, 0, 0);
    this.previewCtx.restore();
    this.setPreviewAlpha(snapshot.alpha);
    return true;
  }

  /**
   * Composites the active preview layer onto the canonical artwork layer at alpha, then clears preview.
   */
  commitPreview(alpha: number): void {
    if (this.destroyed || !this.previewCanvas) {
      return;
    }
    this.ensureArtworkSurface();
    if (this.artworkCtx && alpha > 0) {
      this.artworkCtx.save();
      this.artworkCtx.globalCompositeOperation = 'source-over';
      this.artworkCtx.globalAlpha = Math.min(Math.max(alpha, 0), 1);
      this.artworkCtx.drawImage(
        this.previewCanvas,
        0,
        0,
        this.logicalWidth,
        this.logicalHeight,
      );
      this.artworkCtx.restore();
    }
    this.clearPreview();
  }

  /**
   * Captures a pixel-exact snapshot of the canonical 1200x900 artwork layer
   * (excluding preview overlays and display background).
   */
  captureArtworkSnapshot(): ImageData | null {
    if (this.destroyed) {
      return null;
    }
    this.ensureArtworkSurface();
    if (
      !this.artworkCtx ||
      typeof this.artworkCtx.getImageData !== 'function'
    ) {
      return null;
    }
    return this.artworkCtx.getImageData(
      0,
      0,
      this.logicalWidth,
      this.logicalHeight,
    );
  }

  /**
   * Restores a previously captured artwork snapshot onto the canonical 1200x900 layer.
   */
  restoreArtworkSnapshot(snapshot: ImageData): boolean {
    if (this.destroyed) {
      return false;
    }
    this.ensureArtworkSurface();
    if (
      !this.artworkCtx ||
      typeof this.artworkCtx.putImageData !== 'function'
    ) {
      return false;
    }
    this.artworkCtx.save();
    this.artworkCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.artworkCtx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    this.artworkCtx.putImageData(snapshot, 0, 0);
    this.artworkCtx.restore();
    return true;
  }

  /**
   * Clears all committed pixels on the canonical 1200x900 artwork layer.
   */
  clearArtwork(): void {
    if (this.destroyed) {
      return;
    }
    this.ensureArtworkSurface();
    if (!this.artworkCtx) {
      return;
    }
    this.artworkCtx.save();
    this.artworkCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.artworkCtx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    this.artworkCtx.restore();
  }

  private getDisplayRect(): DisplayRect {
    if (this.displayCanvas) {
      const rect = this.displayCanvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return rect;
      }
    }
    return {
      left: 0,
      top: 0,
      width: this.metrics.cssWidth,
      height: this.metrics.cssHeight,
    };
  }

  getViewport(): ViewportTransform {
    return this.viewport;
  }

  setViewport(next: ViewportTransform): ViewportTransform {
    if (this.destroyed) {
      return this.viewport;
    }
    this.viewport = clampViewport(next, this.logicalWidth, this.logicalHeight);
    this.render();
    return this.viewport;
  }

  resetViewport(): ViewportTransform {
    return this.setViewport(DEFAULT_VIEWPORT);
  }

  zoomAt(
    targetZoom: number,
    focalClientX?: number,
    focalClientY?: number,
  ): ViewportTransform {
    const rect = this.getDisplayRect();
    const focalX = focalClientX ?? rect.left + rect.width / 2;
    const focalY = focalClientY ?? rect.top + rect.height / 2;
    const next = zoomAtPoint(
      this.viewport,
      targetZoom,
      focalX,
      focalY,
      rect,
      this.logicalWidth,
      this.logicalHeight,
    );
    return this.setViewport(next);
  }

  panBy(deltaClientX: number, deltaClientY: number): ViewportTransform {
    const rect = this.getDisplayRect();
    const next = panByDisplayDelta(
      this.viewport,
      deltaClientX,
      deltaClientY,
      rect,
      this.logicalWidth,
      this.logicalHeight,
    );
    return this.setViewport(next);
  }

  /**
   * Maps browser client coordinates onto the canonical logical canvas coordinate system.
   */
  clientToLogical(clientX: number, clientY: number): LogicalPoint | null {
    if (!this.displayCanvas || this.destroyed) {
      return null;
    }
    const rect = this.displayCanvas.getBoundingClientRect();
    return screenToLogicalWithViewport(
      clientX,
      clientY,
      rect,
      this.viewport,
      this.logicalWidth,
      this.logicalHeight,
    );
  }

  isGridVisible(): boolean {
    return this.gridVisible;
  }

  setGridVisible(visible: boolean): boolean {
    if (this.destroyed) {
      return this.gridVisible;
    }
    const next = Boolean(visible);
    if (next === this.gridVisible) {
      return this.gridVisible;
    }
    this.gridVisible = next;
    this.render();
    return this.gridVisible;
  }

  toggleGrid(): boolean {
    return this.setGridVisible(!this.gridVisible);
  }

  /**
   * Exports the canonical 1200x900 transparent artwork layer as a PNG Blob,
   * excluding display background, grid overlay, zoom/pan, preview, and UI.
   */
  exportPngBlob(): Promise<Blob> {
    if (this.destroyed) {
      return Promise.reject(
        new Error('Cannot export a destroyed canvas surface.'),
      );
    }
    this.ensureArtworkSurface();
    if (!this.artworkCanvas) {
      return Promise.reject(
        new Error('Canonical artwork surface is unavailable.'),
      );
    }
    return canvasToPngBlob(this.artworkCanvas);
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
    this.previewCanvas = null;
    this.previewCtx = null;
  }
}
