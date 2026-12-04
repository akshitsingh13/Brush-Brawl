import type { LogicalPoint } from '../canvas/coordinates';
import {
  drawBrushDot,
  drawBrushSegment,
  type BrushStyle,
  type DrawingTool,
} from './brush';

export type ShapeTool = 'line' | 'rectangle' | 'circle';

export interface RectangleBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CircleGeometry {
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
}

export function isShapeTool(tool: DrawingTool): tool is ShapeTool {
  return tool === 'line' || tool === 'rectangle' || tool === 'circle';
}

/**
 * Computes top-left origin and non-negative width/height for any drag direction.
 */
export function normalizeRectangleBounds(
  start: LogicalPoint,
  end: LogicalPoint,
): RectangleBounds {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

/**
 * Computes centre-and-radius circle geometry where start is the centre
 * and distance to edge determines radius.
 */
export function computeCircleGeometry(
  center: LogicalPoint,
  edge: LogicalPoint,
): CircleGeometry {
  return {
    cx: center.x,
    cy: center.y,
    radius: Math.hypot(edge.x - center.x, edge.y - center.y),
  };
}

/**
 * Renders Line (stroke-only using brush size) or Rectangle/Circle
 * (outline, fill, or both using independent shapeThickness),
 * preserving context state and handling zero-size drags safely.
 */
export function drawShape(
  ctx: CanvasRenderingContext2D,
  tool: ShapeTool,
  start: LogicalPoint,
  end: LogicalPoint,
  style: BrushStyle,
  alphaOverride?: number,
): void {
  const alpha =
    alphaOverride !== undefined ? alphaOverride : style.opacity / 100;

  if (tool === 'line') {
    if (start.x === end.x && start.y === end.y) {
      drawBrushDot(ctx, start, style, alpha);
      return;
    }
    drawBrushSegment(ctx, start, end, style, alpha);
    return;
  }

  const outlineStyle: BrushStyle = {
    ...style,
    size: style.shapeThickness,
  };
  const shouldFill = style.shapeMode === 'fill' || style.shapeMode === 'both';
  const shouldStroke =
    style.shapeMode === 'outline' || style.shapeMode === 'both';

  if (tool === 'rectangle') {
    const { x, y, width, height } = normalizeRectangleBounds(start, end);
    if (width === 0 && height === 0) {
      drawBrushDot(ctx, start, outlineStyle, alpha);
      return;
    }
    if (width === 0 || height === 0) {
      if (shouldStroke) {
        drawBrushSegment(ctx, start, end, outlineStyle, alpha);
      }
      return;
    }
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = alpha;
    if (shouldFill) {
      ctx.fillStyle = style.color;
      ctx.fillRect(x, y, width, height);
    }
    if (shouldStroke) {
      ctx.strokeStyle = style.color;
      ctx.lineWidth = style.shapeThickness;
      ctx.lineJoin = 'miter';
      ctx.strokeRect(x, y, width, height);
    }
    ctx.restore();
    return;
  }

  const { cx, cy, radius } = computeCircleGeometry(start, end);
  if (radius === 0) {
    drawBrushDot(ctx, start, outlineStyle, alpha);
    return;
  }
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  if (shouldFill) {
    ctx.fillStyle = style.color;
    ctx.fill();
  }
  if (shouldStroke) {
    ctx.strokeStyle = style.color;
    ctx.lineWidth = style.shapeThickness;
    ctx.stroke();
  }
  ctx.restore();
}
