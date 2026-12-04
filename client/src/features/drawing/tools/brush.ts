import {
  DEFAULT_BRUSH_COLOR,
  DEFAULT_BRUSH_OPACITY,
  DEFAULT_BRUSH_SIZE,
  DEFAULT_SHAPE_MODE,
  DEFAULT_SHAPE_THICKNESS,
  MAX_BRUSH_OPACITY,
  MAX_BRUSH_SIZE,
  MAX_SHAPE_THICKNESS,
  MIN_BRUSH_OPACITY,
  MIN_BRUSH_SIZE,
  MIN_SHAPE_THICKNESS,
} from '@draw-battle/shared';
import type { LogicalPoint } from '../canvas/coordinates';

export type DrawingTool = 'brush' | 'eraser' | 'line' | 'rectangle' | 'circle';
export type ShapeMode = 'outline' | 'fill' | 'both';

const VALID_TOOLS: ReadonlySet<string> = new Set<DrawingTool>([
  'brush',
  'eraser',
  'line',
  'rectangle',
  'circle',
]);

const VALID_SHAPE_MODES: ReadonlySet<string> = new Set<ShapeMode>([
  'outline',
  'fill',
  'both',
]);

export function normalizeDrawingTool(
  rawTool: string | undefined,
  fallback: DrawingTool = 'brush',
): DrawingTool {
  if (rawTool && VALID_TOOLS.has(rawTool)) {
    return rawTool as DrawingTool;
  }
  return fallback;
}

export function normalizeShapeMode(
  rawMode: string | undefined,
  fallback: ShapeMode = DEFAULT_SHAPE_MODE,
): ShapeMode {
  if (rawMode && VALID_SHAPE_MODES.has(rawMode)) {
    return rawMode as ShapeMode;
  }
  return fallback;
}

export interface BrushStyle {
  readonly tool: DrawingTool;
  readonly color: string;
  readonly size: number;
  readonly opacity: number;
  readonly shapeMode: ShapeMode;
  readonly shapeThickness: number;
}

const HEX_COLOR_6_REGEX = /^#[0-9a-fA-F]{6}$/;
const HEX_COLOR_3_REGEX = /^#[0-9a-fA-F]{3}$/;

/**
 * Validates and normalizes a hex colour string (#RRGGBB or #RGB).
 * Returns fallback if invalid so untrusted strings never reach CanvasRenderingContext2D.
 */
export function normalizeBrushColor(
  rawColor: string,
  fallback = DEFAULT_BRUSH_COLOR,
): string {
  const trimmed = rawColor.trim();
  if (HEX_COLOR_6_REGEX.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (HEX_COLOR_3_REGEX.test(trimmed)) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

/**
 * Clamps brush size to [MIN_BRUSH_SIZE, MAX_BRUSH_SIZE] logical pixels.
 */
export function clampBrushSize(
  rawSize: number,
  fallback = DEFAULT_BRUSH_SIZE,
): number {
  if (!Number.isFinite(rawSize)) {
    return fallback;
  }
  return Math.min(Math.max(rawSize, MIN_BRUSH_SIZE), MAX_BRUSH_SIZE);
}

/**
 * Clamps brush opacity to [MIN_BRUSH_OPACITY, MAX_BRUSH_OPACITY] percent (0..100).
 */
export function clampBrushOpacity(
  rawOpacity: number,
  fallback = DEFAULT_BRUSH_OPACITY,
): number {
  if (!Number.isFinite(rawOpacity)) {
    return fallback;
  }
  return Math.min(Math.max(rawOpacity, MIN_BRUSH_OPACITY), MAX_BRUSH_OPACITY);
}

/**
 * Clamps shape outline thickness to [MIN_SHAPE_THICKNESS, MAX_SHAPE_THICKNESS] logical pixels.
 */
export function clampShapeThickness(
  rawThickness: number,
  fallback = DEFAULT_SHAPE_THICKNESS,
): number {
  if (!Number.isFinite(rawThickness)) {
    return fallback;
  }
  return Math.min(
    Math.max(rawThickness, MIN_SHAPE_THICKNESS),
    MAX_SHAPE_THICKNESS,
  );
}

function applyToolStyle(
  ctx: CanvasRenderingContext2D,
  style: BrushStyle,
  alphaOverride?: number,
): void {
  if (style.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000000';
    ctx.strokeStyle = '#000000';
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha =
      alphaOverride !== undefined ? alphaOverride : style.opacity / 100;
    ctx.fillStyle = style.color;
    ctx.strokeStyle = style.color;
  }
  ctx.lineWidth = style.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

/**
 * Renders an isolated circular brush/eraser dot onto a logical 2D context.
 */
export function drawBrushDot(
  ctx: CanvasRenderingContext2D,
  point: LogicalPoint,
  style: BrushStyle,
  alphaOverride?: number,
): void {
  ctx.save();
  applyToolStyle(ctx, style, alphaOverride);
  ctx.beginPath();
  ctx.arc(point.x, point.y, style.size / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Renders a round-capped straight brush/eraser segment between two logical points.
 */
export function drawBrushSegment(
  ctx: CanvasRenderingContext2D,
  from: LogicalPoint,
  to: LogicalPoint,
  style: BrushStyle,
  alphaOverride?: number,
): void {
  ctx.save();
  applyToolStyle(ctx, style, alphaOverride);
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Renders a smooth quadratic Bezier brush/eraser segment between midpoints.
 */
export function drawBrushCurve(
  ctx: CanvasRenderingContext2D,
  from: LogicalPoint,
  control: LogicalPoint,
  to: LogicalPoint,
  style: BrushStyle,
  alphaOverride?: number,
): void {
  ctx.save();
  applyToolStyle(ctx, style, alphaOverride);
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.quadraticCurveTo(control.x, control.y, to.x, to.y);
  ctx.stroke();
  ctx.restore();
}
