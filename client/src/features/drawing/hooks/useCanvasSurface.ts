import { useEffect, useRef, type RefObject } from 'react';
import {
  CanvasSurface,
  type CanvasSurfaceOptions,
} from '../canvas/CanvasSurface';

export interface UseCanvasSurfaceOptions extends CanvasSurfaceOptions {
  onAttach?: (
    surface: CanvasSurface,
    canvas: HTMLCanvasElement,
  ) => (() => void) | void;
}

export interface UseCanvasSurfaceResult {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  getSurface: () => CanvasSurface | null;
}

/**
 * Mounts a framework-independent CanvasSurface onto a React <canvas> ref,
 * keeps rendering outside React state, and manages ResizeObserver + DPR cleanup.
 */
export function useCanvasSurface(
  options: UseCanvasSurfaceOptions = {},
): UseCanvasSurfaceResult {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const surfaceRef = useRef<CanvasSurface | null>(null);
  const onAttachRef = useRef(options.onAttach);
  onAttachRef.current = options.onAttach;

  const { logicalWidth, logicalHeight, maxDpr, backgroundColor } = options;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const surface = new CanvasSurface({
      logicalWidth,
      logicalHeight,
      maxDpr,
      backgroundColor,
    });
    surfaceRef.current = surface;

    const detach = surface.attach(canvas);
    const detachAttachment = onAttachRef.current?.(surface, canvas);

    const syncFromElement = (width?: number, height?: number) => {
      const rect = canvas.getBoundingClientRect();
      const targetWidth =
        width && width > 0 ? width : rect.width || canvas.clientWidth;
      const targetHeight =
        height && height > 0 ? height : rect.height || canvas.clientHeight;
      if (targetWidth > 0 && targetHeight > 0) {
        surface.resize(targetWidth, targetHeight, window.devicePixelRatio);
      }
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          syncFromElement(entry.contentRect.width, entry.contentRect.height);
        } else {
          syncFromElement();
        }
      });
      resizeObserver.observe(canvas);
    }

    const handleWindowResize = () => {
      syncFromElement();
    };
    window.addEventListener('resize', handleWindowResize);
    window.addEventListener('orientationchange', handleWindowResize);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', handleWindowResize);
      window.removeEventListener('orientationchange', handleWindowResize);
      detachAttachment?.();
      detach();
      surface.destroy();
      if (surfaceRef.current === surface) {
        surfaceRef.current = null;
      }
    };
  }, [logicalWidth, logicalHeight, maxDpr, backgroundColor]);

  return {
    canvasRef,
    getSurface: () => surfaceRef.current,
  };
}
