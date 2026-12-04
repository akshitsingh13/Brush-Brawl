import { z } from 'zod';
import {
  DEFAULT_HISTORY_LIMIT,
  DRAWING_SNAPSHOT_VERSION,
  MAX_BRUSH_OPACITY,
  MAX_BRUSH_SIZE,
  MAX_DRAWING_OPERATIONS_REPLAY,
  MAX_DRAWING_OPERATION_POINTS,
  MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS,
  MAX_SHAPE_THICKNESS,
  MIN_BRUSH_OPACITY,
  MIN_BRUSH_SIZE,
  MIN_SHAPE_THICKNESS,
  SHAPE_MODES,
} from '../constants/index.js';

const nonEmptyDrawingIdSchema = z.string().trim().min(1);

export const normalizedPointSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
});

export type NormalizedPoint = z.infer<typeof normalizedPointSchema>;

export const drawingColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const shapeModeSchema = z.enum(SHAPE_MODES);

export const strokeDrawingOperationSchema = z.object({
  type: z.literal('stroke'),
  sequence: z.number().int().nonnegative(),
  tool: z.enum(['brush', 'eraser']),
  color: drawingColorSchema,
  size: z.number().finite().min(MIN_BRUSH_SIZE).max(MAX_BRUSH_SIZE),
  opacity: z.number().finite().min(MIN_BRUSH_OPACITY).max(MAX_BRUSH_OPACITY),
  points: z
    .array(normalizedPointSchema)
    .min(1)
    .max(MAX_DRAWING_OPERATION_POINTS),
});

export const shapeDrawingOperationSchema = z.object({
  type: z.literal('shape'),
  sequence: z.number().int().nonnegative(),
  tool: z.enum(['line', 'rectangle', 'circle']),
  color: drawingColorSchema,
  size: z.number().finite().min(MIN_BRUSH_SIZE).max(MAX_BRUSH_SIZE),
  opacity: z.number().finite().min(MIN_BRUSH_OPACITY).max(MAX_BRUSH_OPACITY),
  shapeMode: shapeModeSchema,
  shapeThickness: z
    .number()
    .finite()
    .min(MIN_SHAPE_THICKNESS)
    .max(MAX_SHAPE_THICKNESS),
  start: normalizedPointSchema,
  end: normalizedPointSchema,
});

export const clearDrawingOperationSchema = z.object({
  type: z.literal('clear'),
  sequence: z.number().int().nonnegative(),
});

export const drawingOperationSchema = z.discriminatedUnion('type', [
  strokeDrawingOperationSchema,
  shapeDrawingOperationSchema,
  clearDrawingOperationSchema,
]);

export type DrawingOperation = z.infer<typeof drawingOperationSchema>;

export const drawingOperationsArraySchema = z
  .array(drawingOperationSchema)
  .max(MAX_DRAWING_OPERATIONS_REPLAY);

export const undoDrawingOperationSchema = z.object({
  type: z.literal('undo'),
  sequence: z.number().int().nonnegative(),
  targetClientOperationId: nonEmptyDrawingIdSchema,
});

export const redoDrawingOperationSchema = z.object({
  type: z.literal('redo'),
  sequence: z.number().int().nonnegative(),
  targetClientOperationId: nonEmptyDrawingIdSchema,
});

export const drawingCommandOperationSchema = z.discriminatedUnion('type', [
  strokeDrawingOperationSchema,
  shapeDrawingOperationSchema,
  clearDrawingOperationSchema,
  undoDrawingOperationSchema,
  redoDrawingOperationSchema,
]);

export type DrawingCommandOperation = z.infer<
  typeof drawingCommandOperationSchema
>;

export const storedDrawableEntrySchema = z.object({
  clientOperationId: nonEmptyDrawingIdSchema,
  sequence: z.number().int().nonnegative(),
  operation: drawingOperationSchema,
});

export type StoredDrawableEntry = z.infer<typeof storedDrawableEntrySchema>;

export const storedCommandEntrySchema = z.object({
  clientOperationId: nonEmptyDrawingIdSchema,
  sequence: z.number().int().nonnegative(),
  operation: drawingCommandOperationSchema,
});

export type StoredCommandEntry = z.infer<typeof storedCommandEntrySchema>;

export const drawingSnapshotSchema = z.object({
  version: z.literal(DRAWING_SNAPSHOT_VERSION),
  roomId: nonEmptyDrawingIdSchema,
  roundId: nonEmptyDrawingIdSchema,
  guestId: nonEmptyDrawingIdSchema,
  lastSequence: z.number().int().min(-1),
  baseOperations: z
    .array(storedDrawableEntrySchema)
    .max(MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS),
  undoableOperations: z
    .array(storedDrawableEntrySchema)
    .max(DEFAULT_HISTORY_LIMIT),
  redoOperations: z.array(storedDrawableEntrySchema).max(DEFAULT_HISTORY_LIMIT),
  createdAt: z.iso.datetime(),
});

export type DrawingSnapshot = z.infer<typeof drawingSnapshotSchema>;
