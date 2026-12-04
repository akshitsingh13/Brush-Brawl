import {
  DEFAULT_CANVAS_ZOOM,
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  MAX_CANVAS_DPR,
  MAX_CANVAS_ZOOM,
  MIN_CANVAS_ZOOM,
  type NormalizedPoint,
} from '@draw-battle/shared';

export interface LogicalDimensions {
  readonly width: number;
  readonly height: number;
}

export interface LogicalPoint {
  readonly x: number;
  readonly y: number;
}

export interface DisplayRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface DisplayMetrics {
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly dpr: number;
  readonly backingWidth: number;
  readonly backingHeight: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

/**
 * Clamps device pixel ratio to [1, maxDpr], defaulting non-finite or non-positive values to 1.
 */
export function clampDpr(rawDpr: number, maxDpr = MAX_CANVAS_DPR): number {
  const safeMax = Number.isFinite(maxDpr) && maxDpr >= 1 ? maxDpr : 1;
  if (!Number.isFinite(rawDpr) || rawDpr <= 0) {
    return 1;
  }
  return Math.min(Math.max(rawDpr, 1), safeMax);
}

/**
 * Computes backing-store dimensions and display-to-logical scale factors
 * for a given CSS size and DPR without mutating logical canvas dimensions.
 */
export function computeDisplayMetrics(
  cssWidth: number,
  cssHeight: number,
  rawDpr: number,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
  maxDpr = MAX_CANVAS_DPR,
): DisplayMetrics {
  const safeCssWidth =
    Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : logicalWidth;
  const safeCssHeight =
    Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : logicalHeight;
  const dpr = clampDpr(rawDpr, maxDpr);

  return {
    cssWidth: safeCssWidth,
    cssHeight: safeCssHeight,
    dpr,
    backingWidth: Math.max(1, Math.round(safeCssWidth * dpr)),
    backingHeight: Math.max(1, Math.round(safeCssHeight * dpr)),
    scaleX: safeCssWidth / logicalWidth,
    scaleY: safeCssHeight / logicalHeight,
  };
}

/**
 * Maps browser client coordinates (CSS pixels) into logical canvas coordinates (0..logicalWidth, 0..logicalHeight).
 */
export function displayToLogical(
  clientX: number,
  clientY: number,
  rect: DisplayRect,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): LogicalPoint {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
  const relX = (clientX - rect.left) / rect.width;
  const relY = (clientY - rect.top) / rect.height;
  return {
    x: relX * logicalWidth,
    y: relY * logicalHeight,
  };
}

/**
 * Maps logical canvas coordinates back into CSS display coordinates relative to rect.
 */
export function logicalToDisplay(
  logicalX: number,
  logicalY: number,
  rect: DisplayRect,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): { readonly x: number; readonly y: number } {
  return {
    x: rect.left + (logicalX / logicalWidth) * rect.width,
    y: rect.top + (logicalY / logicalHeight) * rect.height,
  };
}

/**
 * Clamps a logical point to the canonical [0, logicalWidth] x [0, logicalHeight] bounds.
 */
export function clampLogicalPoint(
  point: LogicalPoint,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): LogicalPoint {
  return {
    x: Math.min(Math.max(point.x, 0), logicalWidth),
    y: Math.min(Math.max(point.y, 0), logicalHeight),
  };
}

/**
 * Clamps a normalized coordinate to [0, 1].
 */
export function clampNormalizedUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(Math.max(value, 0), 1);
}

/**
 * Converts a logical canvas point (0..logicalWidth, 0..logicalHeight)
 * to resolution-independent normalized coordinates in [0, 1].
 */
export function logicalToNormalized(
  point: LogicalPoint,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): NormalizedPoint {
  const clamped = clampLogicalPoint(point, logicalWidth, logicalHeight);
  return {
    x: logicalWidth > 0 ? clampNormalizedUnit(clamped.x / logicalWidth) : 0,
    y: logicalHeight > 0 ? clampNormalizedUnit(clamped.y / logicalHeight) : 0,
  };
}

/**
 * Converts normalized [0, 1] coordinates back to logical canvas coordinates.
 */
export function normalizedToLogical(
  point: NormalizedPoint,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): LogicalPoint {
  return {
    x: clampNormalizedUnit(point.x) * logicalWidth,
    y: clampNormalizedUnit(point.y) * logicalHeight,
  };
}

/**
 * Deterministically resamples a stroke point array to at most maxPoints,
 * preserving the exact starting point, final endpoint, and overall geometry.
 */
export function resampleStrokePoints<T>(
  points: ReadonlyArray<T>,
  maxPoints: number,
): T[] {
  if (points.length <= maxPoints) {
    return [...points];
  }
  if (maxPoints <= 0) {
    return [];
  }
  if (maxPoints === 1) {
    return [points[0]!];
  }

  const lastIndex = points.length - 1;
  const result: T[] = [points[0]!];

  for (let i = 1; i < maxPoints - 1; i++) {
    const srcIndex = Math.round((i * lastIndex) / (maxPoints - 1));
    result.push(points[srcIndex]!);
  }

  result.push(points[lastIndex]!);
  return result;
}

export interface ViewportTransform {
  readonly zoom: number;
  /** Logical-space left edge of the visible viewport. */
  readonly panX: number;
  /** Logical-space top edge of the visible viewport. */
  readonly panY: number;
}

export const DEFAULT_VIEWPORT: ViewportTransform = {
  zoom: DEFAULT_CANVAS_ZOOM,
  panX: 0,
  panY: 0,
};

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return DEFAULT_CANVAS_ZOOM;
  }
  return Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, zoom));
}

export function clampViewport(
  viewport: ViewportTransform,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): ViewportTransform {
  const zoom = clampZoom(viewport.zoom);
  const maxPanX = Math.max(0, logicalWidth * (1 - 1 / zoom));
  const maxPanY = Math.max(0, logicalHeight * (1 - 1 / zoom));
  const rawPanX = Number.isFinite(viewport.panX) ? viewport.panX : 0;
  const rawPanY = Number.isFinite(viewport.panY) ? viewport.panY : 0;
  return {
    zoom,
    panX: Math.min(maxPanX, Math.max(0, rawPanX)),
    panY: Math.min(maxPanY, Math.max(0, rawPanY)),
  };
}

export function screenToLogicalWithViewport(
  clientX: number,
  clientY: number,
  rect: DisplayRect,
  viewport: ViewportTransform,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): LogicalPoint {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
  const safeViewport = clampViewport(viewport, logicalWidth, logicalHeight);
  const relX = (clientX - rect.left) / rect.width;
  const relY = (clientY - rect.top) / rect.height;
  const visibleWidth = logicalWidth / safeViewport.zoom;
  const visibleHeight = logicalHeight / safeViewport.zoom;
  return clampLogicalPoint(
    {
      x: safeViewport.panX + relX * visibleWidth,
      y: safeViewport.panY + relY * visibleHeight,
    },
    logicalWidth,
    logicalHeight,
  );
}

export function logicalToScreenWithViewport(
  logicalX: number,
  logicalY: number,
  rect: DisplayRect,
  viewport: ViewportTransform,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: rect.left, y: rect.top };
  }
  const safeViewport = clampViewport(viewport, logicalWidth, logicalHeight);
  const visibleWidth = logicalWidth / safeViewport.zoom;
  const visibleHeight = logicalHeight / safeViewport.zoom;
  const relX = (logicalX - safeViewport.panX) / visibleWidth;
  const relY = (logicalY - safeViewport.panY) / visibleHeight;
  return {
    x: rect.left + relX * rect.width,
    y: rect.top + relY * rect.height,
  };
}

export function zoomAtPoint(
  viewport: ViewportTransform,
  targetZoom: number,
  focalClientX: number,
  focalClientY: number,
  rect: DisplayRect,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): ViewportTransform {
  const current = clampViewport(viewport, logicalWidth, logicalHeight);
  const nextZoom = clampZoom(targetZoom);

  const relX =
    rect.width > 0
      ? Math.min(1, Math.max(0, (focalClientX - rect.left) / rect.width))
      : 0.5;
  const relY =
    rect.height > 0
      ? Math.min(1, Math.max(0, (focalClientY - rect.top) / rect.height))
      : 0.5;

  const focalLogicalX = current.panX + relX * (logicalWidth / current.zoom);
  const focalLogicalY = current.panY + relY * (logicalHeight / current.zoom);

  const nextPanX = focalLogicalX - relX * (logicalWidth / nextZoom);
  const nextPanY = focalLogicalY - relY * (logicalHeight / nextZoom);

  return clampViewport(
    { zoom: nextZoom, panX: nextPanX, panY: nextPanY },
    logicalWidth,
    logicalHeight,
  );
}

export function panByDisplayDelta(
  viewport: ViewportTransform,
  deltaClientX: number,
  deltaClientY: number,
  rect: DisplayRect,
  logicalWidth = LOGICAL_CANVAS_WIDTH,
  logicalHeight = LOGICAL_CANVAS_HEIGHT,
): ViewportTransform {
  const current = clampViewport(viewport, logicalWidth, logicalHeight);
  if (rect.width <= 0 || rect.height <= 0) {
    return current;
  }
  const visibleWidth = logicalWidth / current.zoom;
  const visibleHeight = logicalHeight / current.zoom;
  const nextPanX = current.panX - (deltaClientX / rect.width) * visibleWidth;
  const nextPanY = current.panY - (deltaClientY / rect.height) * visibleHeight;
  return clampViewport(
    { zoom: current.zoom, panX: nextPanX, panY: nextPanY },
    logicalWidth,
    logicalHeight,
  );
}
