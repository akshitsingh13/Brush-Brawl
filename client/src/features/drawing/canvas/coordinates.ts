import {
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  MAX_CANVAS_DPR,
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
