import zlib from 'node:zlib';
import {
  drawingOperationsArraySchema,
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  type DrawingOperation,
} from '@draw-battle/shared';

export const DEFAULT_EVALUATION_IMAGE_WIDTH = 800;
export const DEFAULT_EVALUATION_IMAGE_HEIGHT = 600;

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const BACKGROUND_RGB: readonly [number, number, number] = [255, 255, 255];

export interface PrepareDrawingImageOptions {
  readonly width?: number;
  readonly height?: number;
}

export interface PreparedDrawingImage {
  readonly pngBuffer: Buffer;
  readonly dataUri: string;
  readonly width: number;
  readonly height: number;
  readonly byteSize: number;
  readonly isBlank: boolean;
}

interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function parseHexColor(hex: string): RgbColor {
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i]!;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createPngChunk(type: string, data: Buffer): Buffer {
  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([lengthBuffer, typeBuffer, data, crcBuffer]);
}

function encodeRgbPng(
  width: number,
  height: number,
  pixels: Uint8Array,
): Buffer {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // PNG filter type 0 (None)
    const srcStart = y * width * 3;
    raw.set(pixels.subarray(srcStart, srcStart + width * 3), rowStart + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // RGB color type

  return Buffer.concat([
    PNG_SIGNATURE,
    createPngChunk('IHDR', ihdr),
    createPngChunk('IDAT', zlib.deflateSync(raw)),
    createPngChunk('IEND', Buffer.alloc(0)),
  ]);
}

class SoftwareRgbCanvas {
  readonly pixels: Uint8Array;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.pixels = new Uint8Array(width * height * 3);
    this.clear();
  }

  clear(): void {
    this.pixels.fill(255);
  }

  blendPixel(x: number, y: number, color: RgbColor, alpha: number): void {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height || alpha <= 0) {
      return;
    }
    const clampedAlpha = Math.min(1, alpha);
    const idx = (y * this.width + x) * 3;
    if (clampedAlpha >= 1) {
      this.pixels[idx] = color.r;
      this.pixels[idx + 1] = color.g;
      this.pixels[idx + 2] = color.b;
      return;
    }
    const inv = 1 - clampedAlpha;
    this.pixels[idx] = Math.round(
      (this.pixels[idx] ?? BACKGROUND_RGB[0]) * inv + color.r * clampedAlpha,
    );
    this.pixels[idx + 1] = Math.round(
      (this.pixels[idx + 1] ?? BACKGROUND_RGB[1]) * inv +
        color.g * clampedAlpha,
    );
    this.pixels[idx + 2] = Math.round(
      (this.pixels[idx + 2] ?? BACKGROUND_RGB[2]) * inv +
        color.b * clampedAlpha,
    );
  }

  drawDisc(
    cx: number,
    cy: number,
    radius: number,
    color: RgbColor,
    alpha: number,
  ): void {
    const r = Math.max(0.5, radius);
    const minX = Math.max(0, Math.floor(cx - r));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + r));
    const minY = Math.max(0, Math.floor(cy - r));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + r));
    const rSq = r * r;

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= rSq) {
          this.blendPixel(x, y, color, alpha);
        }
      }
    }
  }

  drawSegment(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    color: RgbColor,
    alpha: number,
  ): void {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    if (dist === 0) {
      this.drawDisc(x0, y0, radius, color, alpha);
      return;
    }
    const stepSize = Math.max(1, radius * 0.4);
    const steps = Math.ceil(dist / stepSize);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.drawDisc(
        x0 + (x1 - x0) * t,
        y0 + (y1 - y0) * t,
        radius,
        color,
        alpha,
      );
    }
  }

  fillRect(
    x: number,
    y: number,
    w: number,
    h: number,
    color: RgbColor,
    alpha: number,
  ): void {
    const minX = Math.max(0, Math.floor(x));
    const maxX = Math.min(this.width - 1, Math.ceil(x + w));
    const minY = Math.max(0, Math.floor(y));
    const maxY = Math.min(this.height - 1, Math.ceil(y + h));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        this.blendPixel(px, py, color, alpha);
      }
    }
  }

  strokeRect(
    x: number,
    y: number,
    w: number,
    h: number,
    thickness: number,
    color: RgbColor,
    alpha: number,
  ): void {
    const radius = Math.max(0.5, thickness / 2);
    this.drawSegment(x, y, x + w, y, radius, color, alpha);
    this.drawSegment(x + w, y, x + w, y + h, radius, color, alpha);
    this.drawSegment(x + w, y + h, x, y + h, radius, color, alpha);
    this.drawSegment(x, y + h, x, y, radius, color, alpha);
  }

  fillCircle(
    cx: number,
    cy: number,
    radius: number,
    color: RgbColor,
    alpha: number,
  ): void {
    this.drawDisc(cx, cy, radius, color, alpha);
  }

  strokeCircle(
    cx: number,
    cy: number,
    radius: number,
    thickness: number,
    color: RgbColor,
    alpha: number,
  ): void {
    const half = Math.max(0.5, thickness / 2);
    const outerR = radius + half;
    const innerR = Math.max(0, radius - half);
    const outerSq = outerR * outerR;
    const innerSq = innerR * innerR;
    const minX = Math.max(0, Math.floor(cx - outerR));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + outerR));
    const minY = Math.max(0, Math.floor(cy - outerR));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + outerR));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const dSq = dx * dx + dy * dy;
        if (dSq <= outerSq && dSq >= innerSq) {
          this.blendPixel(x, y, color, alpha);
        }
      }
    }
  }
}

function getVisibleOperations(
  operations: readonly DrawingOperation[],
): DrawingOperation[] {
  let lastClearIndex = -1;
  for (let i = operations.length - 1; i >= 0; i--) {
    if (operations[i]!.type === 'clear') {
      lastClearIndex = i;
      break;
    }
  }
  return lastClearIndex >= 0
    ? operations.slice(lastClearIndex + 1)
    : [...operations];
}

/**
 * Validates canonical `DrawingOperation[]` and rasterizes them into a PNG
 * buffer and data URI suitable for backend vision evaluation.
 */
export function prepareDrawingImage(
  rawOperations: readonly DrawingOperation[],
  options: PrepareDrawingImageOptions = {},
): PreparedDrawingImage {
  const operations = drawingOperationsArraySchema.parse(rawOperations);
  const width = options.width ?? DEFAULT_EVALUATION_IMAGE_WIDTH;
  const height = options.height ?? DEFAULT_EVALUATION_IMAGE_HEIGHT;

  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error('Evaluation image dimensions must be positive integers.');
  }

  const visibleOps = getVisibleOperations(operations);
  const isBlank = visibleOps.length === 0;
  const canvas = new SoftwareRgbCanvas(width, height);
  const scale = Math.min(
    width / LOGICAL_CANVAS_WIDTH,
    height / LOGICAL_CANVAS_HEIGHT,
  );

  for (const op of visibleOps) {
    if (op.type === 'clear') {
      canvas.clear();
      continue;
    }

    const alpha = op.opacity / 100;

    if (op.type === 'stroke') {
      const color =
        op.tool === 'eraser'
          ? { r: 255, g: 255, b: 255 }
          : parseHexColor(op.color);
      const radius = (op.size * scale) / 2;
      const first = op.points[0]!;
      let prevX = first.x * width;
      let prevY = first.y * height;
      canvas.drawDisc(prevX, prevY, radius, color, alpha);

      for (let i = 1; i < op.points.length; i++) {
        const pt = op.points[i]!;
        const nextX = pt.x * width;
        const nextY = pt.y * height;
        canvas.drawSegment(prevX, prevY, nextX, nextY, radius, color, alpha);
        prevX = nextX;
        prevY = nextY;
      }
      continue;
    }

    const color = parseHexColor(op.color);
    const sx = op.start.x * width;
    const sy = op.start.y * height;
    const ex = op.end.x * width;
    const ey = op.end.y * height;

    if (op.tool === 'line') {
      canvas.drawSegment(sx, sy, ex, ey, (op.size * scale) / 2, color, alpha);
      continue;
    }

    const thickness = op.shapeThickness * scale;
    if (op.tool === 'rectangle') {
      const rx = Math.min(sx, ex);
      const ry = Math.min(sy, ey);
      const rw = Math.abs(ex - sx);
      const rh = Math.abs(ey - sy);
      if (op.shapeMode === 'fill' || op.shapeMode === 'both') {
        canvas.fillRect(rx, ry, rw, rh, color, alpha);
      }
      if (op.shapeMode === 'outline' || op.shapeMode === 'both') {
        canvas.strokeRect(rx, ry, rw, rh, thickness, color, alpha);
      }
      continue;
    }

    // Circle: start is center, distance to end is radius
    const circleRadius = Math.hypot(ex - sx, ey - sy);
    if (op.shapeMode === 'fill' || op.shapeMode === 'both') {
      canvas.fillCircle(sx, sy, circleRadius, color, alpha);
    }
    if (op.shapeMode === 'outline' || op.shapeMode === 'both') {
      canvas.strokeCircle(sx, sy, circleRadius, thickness, color, alpha);
    }
  }

  const pngBuffer = encodeRgbPng(width, height, canvas.pixels);
  return {
    pngBuffer,
    dataUri: `data:image/png;base64,${pngBuffer.toString('base64')}`,
    width,
    height,
    byteSize: pngBuffer.byteLength,
    isBlank,
  };
}
