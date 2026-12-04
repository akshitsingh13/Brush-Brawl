import { z } from 'zod';
import {
  MAX_BRUSH_OPACITY,
  MAX_BRUSH_SIZE,
  MAX_DRAWING_OPERATIONS_REPLAY,
  MAX_DRAWING_OPERATION_POINTS,
  MAX_SHAPE_THICKNESS,
  MIN_BRUSH_OPACITY,
  MIN_BRUSH_SIZE,
  MIN_SHAPE_THICKNESS,
  SHAPE_MODES,
} from '../constants/index.js';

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
