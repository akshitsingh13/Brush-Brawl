import type { LogicalPoint } from '../canvas/coordinates';

export interface BrushStyle {
  readonly color: string;
  readonly size: number;
}

/**
 * Renders an isolated circular brush dot onto the logical 2D context.
 */
export function drawBrushDot(
  ctx: CanvasRenderingContext2D,
  point: LogicalPoint,
  style: BrushStyle,
): void {
  ctx.save();
  ctx.fillStyle = style.color;
  ctx.beginPath();
  ctx.arc(point.x, point.y, style.size / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Renders a round-capped straight brush segment between two logical points.
 */
export function drawBrushSegment(
  ctx: CanvasRenderingContext2D,
  from: LogicalPoint,
  to: LogicalPoint,
  style: BrushStyle,
): void {
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Renders a smooth quadratic Bezier brush segment between midpoints.
 */
export function drawBrushCurve(
  ctx: CanvasRenderingContext2D,
  from: LogicalPoint,
  control: LogicalPoint,
  to: LogicalPoint,
  style: BrushStyle,
): void {
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.quadraticCurveTo(control.x, control.y, to.x, to.y);
  ctx.stroke();
  ctx.restore();
}
