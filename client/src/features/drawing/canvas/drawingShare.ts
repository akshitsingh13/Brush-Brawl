import {
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  type RevealedDrawingArtifactResponse,
} from '@draw-battle/shared';
import { CanvasSurface } from './CanvasSurface';
import { canvasToPngBlob, downloadBlobAsFile } from './export';
import { replayDrawingOperations } from './replay';

export const PRODUCTION_SHARE_URL = 'https://brush-brawl.vercel.app';
export const SHARE_PRESET_MESSAGE = `I just played Brush-Brawl! Check it out: ${PRODUCTION_SHARE_URL}`;

export type ShareImageVariant = 'clean' | 'branded';

export interface BuildDrawingFilenameParams {
  readonly roundNumber: number;
  readonly isSuddenDeath: boolean;
  readonly ownerLabel: string;
  readonly variant?: ShareImageVariant;
}

export interface RenderRevealedDrawingParams {
  readonly isRevealReady: boolean;
  readonly isDemoMode?: boolean;
  readonly isBlank: boolean;
  readonly artifact: RevealedDrawingArtifactResponse | undefined;
  readonly variant: ShareImageVariant;
  readonly roundNumber: number;
  readonly isSuddenDeath: boolean;
  readonly targetWord: string;
  readonly ownerLabel: string;
}

export interface ShareNavigatorLike {
  readonly share?: (data: {
    title?: string;
    text?: string;
    files?: File[];
  }) => Promise<void>;
  readonly canShare?: (data: { files?: File[] }) => boolean;
  readonly clipboard?: {
    writeText?: (text: string) => Promise<void>;
  };
}

export type ShareDrawingResult =
  | {
      readonly outcome: 'shared';
      readonly method: 'web_share_file';
      readonly message: string;
    }
  | {
      readonly outcome: 'cancelled';
      readonly method: 'web_share_file';
      readonly message: null;
    }
  | {
      readonly outcome: 'fallback_downloaded';
      readonly copiedMessage: boolean;
      readonly message: string;
    };

export interface ShareDrawingDeps {
  readonly navigatorObj?: ShareNavigatorLike | null;
  readonly downloadFile?: (blob: Blob, filename: string) => void;
  readonly copyText?: (text: string) => Promise<boolean>;
}

function sanitizeFilenameSegment(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.slice(0, 24) || 'player';
}

/**
 * Builds a deterministic, PII-free PNG filename for a revealed drawing.
 */
export function buildRevealedDrawingFilename(
  params: BuildDrawingFilenameParams,
): string {
  const roundPrefix = params.isSuddenDeath
    ? `sd-round-${params.roundNumber}`
    : `round-${params.roundNumber}`;
  const ownerSlug = sanitizeFilenameSegment(params.ownerLabel);
  const variantSuffix = params.variant === 'branded' ? '-branded' : '';
  return `brush-brawl-${roundPrefix}-${ownerSlug}${variantSuffix}.png`;
}

function assertExportPermitted(params: {
  readonly isRevealReady: boolean;
  readonly isDemoMode?: boolean;
  readonly isBlank: boolean;
  readonly artifact: RevealedDrawingArtifactResponse | undefined;
}): void {
  if (params.isDemoMode) {
    throw new Error('Demo mode drawings cannot be downloaded or shared.');
  }
  if (!params.isRevealReady) {
    throw new Error('Drawing cannot be exported before the reveal is ready.');
  }
  if (!params.isBlank && !params.artifact) {
    throw new Error('Drawing artwork is still loading.');
  }
}

async function decodePngBlob(blob: Blob): Promise<CanvasImageSource> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob);
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Image decoding is unavailable in this environment.');
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () =>
        reject(new Error('Failed to decode canonical drawing image.'));
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL?.(objectUrl);
  }
}

function createCanvas2d(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (typeof document === 'undefined') {
    throw new Error('Canvas export is unavailable in this environment.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to initialize 2D export context.');
  }
  return { canvas, ctx };
}

/**
 * Renders the canonical 1200x900 artwork (transparent layer) using CanvasSurface
 * without UI overlays, grid, or editor controls.
 */
export async function renderCanonicalArtworkBlob(
  params: Pick<
    RenderRevealedDrawingParams,
    'isRevealReady' | 'isDemoMode' | 'isBlank' | 'artifact'
  >,
): Promise<Blob> {
  assertExportPermitted(params);

  const surface = new CanvasSurface();
  try {
    if (!params.isBlank && params.artifact) {
      replayDrawingOperations(surface, params.artifact.operations);
    }
    return await surface.exportPngBlob();
  } finally {
    surface.destroy();
  }
}

/**
 * Composes either a Clean (1200x900 white-backed canonical artwork) or Branded
 * (Brush-Brawl card with production URL) PNG Blob from the canonical artwork.
 */
export async function composeRevealedDrawingPng(
  params: RenderRevealedDrawingParams,
  renderCanonical: typeof renderCanonicalArtworkBlob = renderCanonicalArtworkBlob,
): Promise<Blob> {
  const canonicalBlob = await renderCanonical(params);
  const artworkImage = await decodePngBlob(canonicalBlob);

  if (params.variant === 'clean') {
    const { canvas, ctx } = createCanvas2d(
      LOGICAL_CANVAS_WIDTH,
      LOGICAL_CANVAS_HEIGHT,
    );
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, LOGICAL_CANVAS_WIDTH, LOGICAL_CANVAS_HEIGHT);
    ctx.drawImage(
      artworkImage,
      0,
      0,
      LOGICAL_CANVAS_WIDTH,
      LOGICAL_CANVAS_HEIGHT,
    );
    return canvasToPngBlob(canvas);
  }

  // Branded layout: 1200x1040 warm-paper card keeping the 4:3 drawing as main focus
  const cardWidth = LOGICAL_CANVAS_WIDTH;
  const cardHeight = 1040;
  const paddingX = 40;
  const headerHeight = 84;
  const frameWidth = cardWidth - paddingX * 2;
  const frameHeight = Math.round((frameWidth * 3) / 4); // 1120x840 exact 4:3

  const { canvas, ctx } = createCanvas2d(cardWidth, cardHeight);

  // Outer warm paper background (DESIGN.md)
  ctx.fillStyle = '#FFFDF7';
  ctx.fillRect(0, 0, cardWidth, cardHeight);

  // Header identity & round label
  ctx.fillStyle = '#242238';
  ctx.font = '800 30px system-ui, -apple-system, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('BRUSH-BRAWL', paddingX, 46);

  const roundLabel = params.isSuddenDeath
    ? `Sudden Death · Round ${params.roundNumber} · "${params.targetWord}"`
    : `Round ${params.roundNumber} · "${params.targetWord}"`;
  ctx.fillStyle = '#4F46E5';
  ctx.font = '700 20px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(roundLabel, cardWidth - paddingX, 46);
  ctx.textAlign = 'left';

  // Framed canonical drawing
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(paddingX, headerHeight, frameWidth, frameHeight);
  ctx.drawImage(artworkImage, paddingX, headerHeight, frameWidth, frameHeight);
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#242238';
  ctx.strokeRect(paddingX, headerHeight, frameWidth, frameHeight);

  // Footer with owner label & production URL
  const footerY = headerHeight + frameHeight + 56;
  ctx.fillStyle = '#6B7280';
  ctx.font = '600 20px system-ui, -apple-system, sans-serif';
  ctx.fillText(`Drawn by ${params.ownerLabel}`, paddingX, footerY);

  ctx.fillStyle = '#242238';
  ctx.font = '700 20px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(PRODUCTION_SHARE_URL, cardWidth - paddingX, footerY);
  ctx.textAlign = 'left';

  return canvasToPngBlob(canvas);
}

export async function copySharePresetMessage(
  navigatorObj: ShareNavigatorLike | null = typeof navigator !== 'undefined'
    ? navigator
    : null,
): Promise<boolean> {
  if (!navigatorObj?.clipboard?.writeText) {
    return false;
  }
  try {
    await navigatorObj.clipboard.writeText(SHARE_PRESET_MESSAGE);
    return true;
  } catch {
    return false;
  }
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * Shares a generated PNG Blob via Web Share API when file sharing is supported.
 * Distinguishes user cancellation (AbortError) from failures, and falls back to
 * downloading the image + copying the preset message when file sharing is unavailable.
 */
export async function shareRevealedDrawing(
  params: {
    readonly blob: Blob;
    readonly filename: string;
    readonly isDemoMode?: boolean;
  },
  deps: ShareDrawingDeps = {},
): Promise<ShareDrawingResult> {
  if (params.isDemoMode) {
    throw new Error('Demo mode drawings cannot be downloaded or shared.');
  }

  const nav =
    deps.navigatorObj !== undefined
      ? deps.navigatorObj
      : typeof navigator !== 'undefined'
        ? navigator
        : null;
  const downloadFile = deps.downloadFile ?? downloadBlobAsFile;
  const copyText = deps.copyText ?? (() => copySharePresetMessage(nav));

  const shareFile =
    typeof File !== 'undefined'
      ? new File([params.blob], params.filename, { type: 'image/png' })
      : null;

  const canShareFiles =
    Boolean(shareFile) &&
    typeof nav?.share === 'function' &&
    (typeof nav.canShare !== 'function' ||
      nav.canShare({ files: [shareFile!] }));

  if (canShareFiles && shareFile && nav?.share) {
    try {
      await nav.share({
        title: 'Brush-Brawl Drawing',
        text: SHARE_PRESET_MESSAGE,
        files: [shareFile],
      });
      return {
        outcome: 'shared',
        method: 'web_share_file',
        message: 'Drawing shared!',
      };
    } catch (error) {
      if (isAbortError(error)) {
        return {
          outcome: 'cancelled',
          method: 'web_share_file',
          message: null,
        };
      }
      throw error instanceof Error
        ? error
        : new Error('Unable to share drawing right now.');
    }
  }

  downloadFile(params.blob, params.filename);
  const copiedMessage = await copyText(SHARE_PRESET_MESSAGE);
  return {
    outcome: 'fallback_downloaded',
    copiedMessage,
    message: copiedMessage
      ? 'Image downloaded and share message copied!'
      : 'Image downloaded! Copy the link below to share.',
  };
}
