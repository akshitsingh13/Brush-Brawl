import { useRef, type RefObject } from 'react';
import {
  DrawingEngine,
  type DrawingEngineOptions,
} from '../canvas/DrawingEngine';
import { useCanvasSurface } from './useCanvasSurface';

export interface UseDrawingEngineResult {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  getEngine: () => DrawingEngine | null;
}

function safeReleasePointerCapture(
  canvas: HTMLCanvasElement,
  pointerId: number,
): void {
  try {
    if (canvas.hasPointerCapture?.(pointerId)) {
      canvas.releasePointerCapture(pointerId);
    }
  } catch {
    // Ignore if pointer capture is already released or unsupported.
  }
}

/**
 * Attaches Pointer Events (mouse, pen, touch) to a <canvas> element
 * and delegates stroke lifecycle to a DrawingEngine without React re-renders.
 */
export function bindDrawingPointerEvents(
  canvas: HTMLCanvasElement,
  engine: DrawingEngine,
): () => void {
  const handlePointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
      return;
    }
    if (engine.isStrokeActive()) {
      return;
    }

    const started = engine.beginStroke(
      event.pointerId,
      event.clientX,
      event.clientY,
    );
    if (!started) {
      return;
    }

    event.preventDefault();
    try {
      canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic PointerEvents in tests may not have an active browser pointer.
    }
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (engine.getActivePointerId() !== event.pointerId) {
      return;
    }
    const coalesced =
      typeof event.getCoalescedEvents === 'function'
        ? event.getCoalescedEvents()
        : [];
    const samples = coalesced.length > 0 ? coalesced : [event];
    engine.extendStroke(event.pointerId, samples);
  };

  const handlePointerUp = (event: PointerEvent) => {
    if (engine.getActivePointerId() !== event.pointerId) {
      return;
    }
    engine.endStroke(event.pointerId);
    safeReleasePointerCapture(canvas, event.pointerId);
  };

  const handlePointerCancel = (event: PointerEvent) => {
    if (engine.getActivePointerId() !== event.pointerId) {
      return;
    }
    engine.cancelStroke(event.pointerId);
    safeReleasePointerCapture(canvas, event.pointerId);
  };

  const handleLostPointerCapture = (event: PointerEvent) => {
    if (engine.getActivePointerId() !== event.pointerId) {
      return;
    }
    engine.cancelStroke(event.pointerId);
  };

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointercancel', handlePointerCancel);
  canvas.addEventListener('lostpointercapture', handleLostPointerCapture);

  return () => {
    canvas.removeEventListener('pointerdown', handlePointerDown);
    canvas.removeEventListener('pointermove', handlePointerMove);
    canvas.removeEventListener('pointerup', handlePointerUp);
    canvas.removeEventListener('pointercancel', handlePointerCancel);
    canvas.removeEventListener('lostpointercapture', handleLostPointerCapture);

    const activeId = engine.getActivePointerId();
    if (activeId !== null) {
      safeReleasePointerCapture(canvas, activeId);
    }
    engine.cancelStroke();
  };
}

/**
 * Composes M2.1 useCanvasSurface with a DrawingEngine and Pointer Events lifecycle.
 */
export function useDrawingEngine(
  options: Omit<DrawingEngineOptions, 'surface'> = {},
): UseDrawingEngineResult {
  const engineRef = useRef<DrawingEngine | null>(null);

  const { canvasRef } = useCanvasSurface({
    ...options.surfaceOptions,
    onAttach: (surface, canvas) => {
      const engine = new DrawingEngine({
        surface,
        brushColor: options.brushColor,
        brushSize: options.brushSize,
      });
      engineRef.current = engine;
      const unbind = bindDrawingPointerEvents(canvas, engine);

      return () => {
        unbind();
        engine.cancelStroke();
        if (engineRef.current === engine) {
          engineRef.current = null;
        }
      };
    },
  });

  return {
    canvasRef,
    getEngine: () => engineRef.current,
  };
}
