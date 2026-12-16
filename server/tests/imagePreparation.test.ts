import type { DrawingOperation } from '@draw-battle/shared';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EVALUATION_IMAGE_HEIGHT,
  DEFAULT_EVALUATION_IMAGE_WIDTH,
  prepareDrawingImage,
} from '../dist/modules/ai-judge/image-preparation.js';

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readPngDimensions(buffer: Buffer): { width: number; height: number } {
  expect(buffer.subarray(0, 8)).toEqual(PNG_MAGIC);
  expect(buffer.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

describe('M5.3B Stage A — prepareDrawingImage', () => {
  it('handles empty drawings safely and returns a valid blank PNG with white background', () => {
    const result = prepareDrawingImage([]);

    expect(result.isBlank).toBe(true);
    expect(result.width).toBe(DEFAULT_EVALUATION_IMAGE_WIDTH);
    expect(result.height).toBe(DEFAULT_EVALUATION_IMAGE_HEIGHT);
    expect(result.byteSize).toBe(result.pngBuffer.byteLength);
    expect(result.dataUri.startsWith('data:image/png;base64,')).toBe(true);
    expect(readPngDimensions(result.pngBuffer)).toEqual({
      width: 800,
      height: 600,
    });
  });

  it('treats drawings ending in clear as blank', () => {
    const ops: DrawingOperation[] = [
      {
        type: 'stroke',
        sequence: 0,
        tool: 'brush',
        color: '#FF0000',
        size: 12,
        opacity: 100,
        points: [
          { x: 0.2, y: 0.2 },
          { x: 0.8, y: 0.8 },
        ],
      },
      {
        type: 'clear',
        sequence: 1,
      },
    ];

    const blankRes = prepareDrawingImage([]);
    const clearedRes = prepareDrawingImage(ops);
    expect(clearedRes.isBlank).toBe(true);
    expect(clearedRes.pngBuffer.equals(blankRes.pngBuffer)).toBe(true);
  });

  it('rasterizes single stroke, multiple strokes, different colors/sizes, and shapes into distinct valid PNGs', () => {
    const blank = prepareDrawingImage([]);
    const singleStroke = prepareDrawingImage([
      {
        type: 'stroke',
        sequence: 0,
        tool: 'brush',
        color: '#242238',
        size: 8,
        opacity: 100,
        points: [
          { x: 0.2, y: 0.3 },
          { x: 0.6, y: 0.3 },
        ],
      },
    ]);
    expect(singleStroke.isBlank).toBe(false);
    expect(singleStroke.pngBuffer.equals(blank.pngBuffer)).toBe(false);

    const multiStrokeAndShapes = prepareDrawingImage([
      {
        type: 'stroke',
        sequence: 0,
        tool: 'brush',
        color: '#FF5C7A',
        size: 24,
        opacity: 80,
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.4 },
          { x: 0.8, y: 0.2 },
        ],
      },
      {
        type: 'shape',
        sequence: 1,
        tool: 'rectangle',
        color: '#111827',
        size: 4,
        opacity: 100,
        shapeMode: 'both',
        shapeThickness: 6,
        start: { x: 0.25, y: 0.45 },
        end: { x: 0.75, y: 0.85 },
      },
      {
        type: 'shape',
        sequence: 2,
        tool: 'circle',
        color: '#5CE1E6',
        size: 4,
        opacity: 100,
        shapeMode: 'outline',
        shapeThickness: 6,
        start: { x: 0.5, y: 0.3 },
        end: { x: 0.65, y: 0.3 },
      },
      {
        type: 'shape',
        sequence: 3,
        tool: 'line',
        color: '#242238',
        size: 10,
        opacity: 100,
        shapeMode: 'outline',
        shapeThickness: 4,
        start: { x: 0.2, y: 0.45 },
        end: { x: 0.5, y: 0.15 },
      },
      {
        type: 'stroke',
        sequence: 4,
        tool: 'eraser',
        color: '#000000',
        size: 10,
        opacity: 100,
        points: [
          { x: 0.45, y: 0.65 },
          { x: 0.55, y: 0.75 },
        ],
      },
    ]);

    expect(multiStrokeAndShapes.isBlank).toBe(false);
    expect(multiStrokeAndShapes.pngBuffer.equals(singleStroke.pngBuffer)).toBe(
      false,
    );
    expect(readPngDimensions(multiStrokeAndShapes.pngBuffer)).toEqual({
      width: 800,
      height: 600,
    });
  });

  it('supports full 1200x900 logical canvas dimensions when requested', () => {
    const res = prepareDrawingImage([], { width: 1200, height: 900 });
    expect(readPngDimensions(res.pngBuffer)).toEqual({
      width: 1200,
      height: 900,
    });
  });

  it('rejects malformed drawing operations and invalid image dimensions', () => {
    expect(() =>
      prepareDrawingImage([
        {
          type: 'stroke',
          sequence: 0,
          tool: 'brush',
          color: 'not-a-hex',
          size: 8,
          opacity: 100,
          points: [{ x: 2.5, y: 0.5 }],
        } as unknown as DrawingOperation,
      ]),
    ).toThrow();

    expect(() => prepareDrawingImage([], { width: 0, height: 600 })).toThrow(
      /positive integers/i,
    );
  });
});
