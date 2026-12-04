import { DEFAULT_EXPORT_FILENAME } from '@draw-battle/shared';

/**
 * Exports an HTMLCanvasElement as a PNG Blob using the browser-native toBlob API.
 * Rejects cleanly if the canvas is missing or encoding fails.
 */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      reject(
        new Error('Canvas PNG export is unavailable in this environment.'),
      );
      return;
    }

    try {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('Failed to encode artwork as PNG.'));
          return;
        }
        resolve(blob);
      }, 'image/png');
    } catch (error) {
      reject(
        error instanceof Error
          ? error
          : new Error('Failed to export artwork as PNG.'),
      );
    }
  });
}

/**
 * Triggers a browser file download for a Blob and revokes the temporary object URL.
 */
export function downloadBlobAsFile(
  blob: Blob,
  filename = DEFAULT_EXPORT_FILENAME,
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error('File download is unavailable in this environment.');
  }

  const safeFilename = filename.trim() || DEFAULT_EXPORT_FILENAME;
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = safeFilename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';

  let clickSucceeded = false;
  try {
    document.body?.appendChild(anchor);
    anchor.click();
    clickSucceeded = true;
  } finally {
    anchor.remove?.();
    if (typeof URL.revokeObjectURL === 'function') {
      if (clickSucceeded) {
        setTimeout(() => {
          URL.revokeObjectURL(objectUrl);
        }, 1000);
      } else {
        URL.revokeObjectURL(objectUrl);
      }
    }
  }
}
