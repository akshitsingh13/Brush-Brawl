import {
  DEFAULT_SHAPE_MODE,
  DEFAULT_SHAPE_THICKNESS,
  drawingOperationsArraySchema,
  type DrawingOperation,
} from '@draw-battle/shared';
import {
  drawBrushCurve,
  drawBrushDot,
  drawBrushSegment,
  type BrushStyle,
} from '../tools/brush';
import { drawShape } from '../tools/shapes';
import type { CanvasSurface } from './CanvasSurface';
import { normalizedToLogical, type LogicalPoint } from './coordinates';

function renderStrokePoints(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<LogicalPoint>,
  style: BrushStyle,
  alphaOverride?: number,
): void {
  const first = points[0];
  if (!first) {
    return;
  }

  drawBrushDot(ctx, first, style, alphaOverride);
  if (points.length === 1) {
    return;
  }

  let prev = first;
  let lastMidpoint = first;

  for (let i = 1; i < points.length; i++) {
    const next = points[i]!;
    if (prev.x === next.x && prev.y === next.y) {
      continue;
    }
    const mid: LogicalPoint = {
      x: (prev.x + next.x) / 2,
      y: (prev.y + next.y) / 2,
    };
    drawBrushCurve(ctx, lastMidpoint, prev, mid, style, alphaOverride);
    lastMidpoint = mid;
    prev = next;
  }

  const last = points[points.length - 1]!;
  if (lastMidpoint.x !== last.x || lastMidpoint.y !== last.y) {
    drawBrushSegment(ctx, lastMidpoint, last, style, alphaOverride);
  }
}

/**
 * Renders a single validated DrawingOperation onto the canonical logical surface,
 * preserving exact opacity, destination-out erasing, and shape mode semantics.
 */
export function renderDrawingOperation(
  surface: CanvasSurface,
  op: DrawingOperation,
): void {
  if (op.type === 'clear') {
    surface.clearPreview();
    surface.clearArtwork();
    return;
  }

  const { width, height } = surface.getLogicalDimensions();

  if (op.type === 'stroke') {
    const style: BrushStyle = {
      tool: op.tool,
      color: op.color,
      size: op.size,
      opacity: op.opacity,
      shapeMode: DEFAULT_SHAPE_MODE,
      shapeThickness: DEFAULT_SHAPE_THICKNESS,
    };
    const logicalPoints = op.points.map((p) =>
      normalizedToLogical(p, width, height),
    );
    const usePreview = op.tool === 'brush' && op.opacity < 100;

    if (usePreview) {
      surface.clearPreview();
      const previewCtx = surface.getPreviewContext();
      if (!previewCtx) {
        return;
      }
      renderStrokePoints(previewCtx, logicalPoints, style, 1);
      surface.commitPreview(op.opacity / 100);
      return;
    }

    const artworkCtx = surface.getArtworkContext();
    if (!artworkCtx) {
      return;
    }
    renderStrokePoints(artworkCtx, logicalPoints, style);
    return;
  }

  const style: BrushStyle = {
    tool: op.tool,
    color: op.color,
    size: op.size,
    opacity: op.opacity,
    shapeMode: op.shapeMode,
    shapeThickness: op.shapeThickness,
  };
  const start = normalizedToLogical(op.start, width, height);
  const end = normalizedToLogical(op.end, width, height);

  if (op.opacity < 100) {
    surface.clearPreview();
    const previewCtx = surface.getPreviewContext();
    if (!previewCtx) {
      return;
    }
    drawShape(previewCtx, op.tool, start, end, style, 1);
    surface.commitPreview(op.opacity / 100);
    return;
  }

  const artworkCtx = surface.getArtworkContext();
  if (!artworkCtx) {
    return;
  }
  drawShape(artworkCtx, op.tool, start, end, style);
}

/**
 * Validates and deterministically replays a sequence of normalized DrawingOperations
 * onto the canonical logical surface, reconstructing the exact artwork.
 */
export function replayDrawingOperations(
  surface: CanvasSurface,
  rawOperations: unknown,
): DrawingOperation[] {
  const validated = drawingOperationsArraySchema.parse(rawOperations);
  const ordered = [...validated].sort((a, b) => a.sequence - b.sequence);

  surface.clearPreview();
  surface.clearArtwork();

  for (const op of ordered) {
    renderDrawingOperation(surface, op);
  }

  surface.render();
  return ordered;
}
