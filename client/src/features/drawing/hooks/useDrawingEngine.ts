import { ZOOM_STEP } from '@draw-battle/shared';
import { getErrorMessage } from '../../../utils/errors';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  DEFAULT_VIEWPORT,
  type ViewportTransform,
} from '../canvas/coordinates';
import {
  DrawingEngine,
  type DrawingEngineOptions,
} from '../canvas/DrawingEngine';
import type { HistoryAvailability } from '../canvas/HistoryManager';
import type { BrushStyle } from '../tools/brush';
import { useCanvasSurface } from './useCanvasSurface';

export interface UseDrawingEngineResult {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  getEngine: () => DrawingEngine | null;
  history: HistoryAvailability;
  viewport: ViewportTransform;
  gridVisible: boolean;
  exportError: string | null;
  undo: () => boolean;
  redo: () => boolean;
  clear: () => boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  resetViewport: () => void;
  toggleGrid: () => boolean;
  exportPng: (filename?: string) => Promise<boolean>;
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
 * Attaches Pointer Events (mouse, pen, touch, multi-touch pinch/pan) and wheel zoom
 * to a <canvas> element and delegates to a DrawingEngine without React re-renders.
 */
export function bindDrawingPointerEvents(
  canvas: HTMLCanvasElement,
  engine: DrawingEngine,
): () => void {
  const activeTouchPointers = new Map<
    number,
    { clientX: number; clientY: number }
  >();
  let activeDrawingPointerType: string | null = null;
  let isPinching = false;
  let lastPinchMidX = 0;
  let lastPinchMidY = 0;
  let lastPinchDistance = 0;

  const getPinchMetrics = () => {
    const iterator = activeTouchPointers.values();
    const first = iterator.next().value;
    const second = iterator.next().value;
    if (!first || !second) {
      return null;
    }
    return {
      midX: (first.clientX + second.clientX) / 2,
      midY: (first.clientY + second.clientY) / 2,
      distance: Math.hypot(
        second.clientX - first.clientX,
        second.clientY - first.clientY,
      ),
    };
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
      return;
    }

    if (event.pointerType === 'touch') {
      // Palm rejection: do not let touch gestures interrupt an active mouse/pen stroke.
      if (engine.isStrokeActive() && activeDrawingPointerType !== 'touch') {
        return;
      }

      activeTouchPointers.set(event.pointerId, {
        clientX: event.clientX,
        clientY: event.clientY,
      });

      if (activeTouchPointers.size >= 2) {
        const previousPointerId = engine.getActivePointerId();
        if (previousPointerId !== null) {
          engine.cancelStroke(previousPointerId);
          safeReleasePointerCapture(canvas, previousPointerId);
        }
        activeDrawingPointerType = null;
        isPinching = true;
        const metrics = getPinchMetrics();
        if (metrics) {
          lastPinchMidX = metrics.midX;
          lastPinchMidY = metrics.midY;
          lastPinchDistance = metrics.distance;
        }
        event.preventDefault();
        return;
      }
    }

    if (isPinching || engine.isStrokeActive()) {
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

    activeDrawingPointerType = event.pointerType || 'mouse';

    event.preventDefault();
    try {
      canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic PointerEvents in tests may not have an active browser pointer.
    }
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (
      event.pointerType === 'touch' &&
      activeTouchPointers.has(event.pointerId)
    ) {
      activeTouchPointers.set(event.pointerId, {
        clientX: event.clientX,
        clientY: event.clientY,
      });
    }

    if (isPinching && activeTouchPointers.size >= 2) {
      const metrics = getPinchMetrics();
      if (!metrics) {
        return;
      }
      engine.panBy(metrics.midX - lastPinchMidX, metrics.midY - lastPinchMidY);
      if (lastPinchDistance > 0 && metrics.distance > 0) {
        const scaleFactor = metrics.distance / lastPinchDistance;
        engine.zoomAt(
          engine.getViewport().zoom * scaleFactor,
          metrics.midX,
          metrics.midY,
        );
      }
      lastPinchMidX = metrics.midX;
      lastPinchMidY = metrics.midY;
      lastPinchDistance = metrics.distance;
      event.preventDefault();
      return;
    }

    if (isPinching || engine.getActivePointerId() !== event.pointerId) {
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
    activeTouchPointers.delete(event.pointerId);
    if (isPinching) {
      if (activeTouchPointers.size === 0) {
        isPinching = false;
        lastPinchDistance = 0;
      }
      safeReleasePointerCapture(canvas, event.pointerId);
      return;
    }
    if (engine.getActivePointerId() !== event.pointerId) {
      return;
    }
    engine.endStroke(event.pointerId);
    activeDrawingPointerType = null;
    safeReleasePointerCapture(canvas, event.pointerId);
  };

  const handlePointerCancel = (event: PointerEvent) => {
    activeTouchPointers.delete(event.pointerId);
    if (isPinching) {
      if (activeTouchPointers.size === 0) {
        isPinching = false;
        lastPinchDistance = 0;
      }
      safeReleasePointerCapture(canvas, event.pointerId);
      return;
    }
    if (engine.getActivePointerId() !== event.pointerId) {
      return;
    }
    engine.cancelStroke(event.pointerId);
    activeDrawingPointerType = null;
    safeReleasePointerCapture(canvas, event.pointerId);
  };

  const handleLostPointerCapture = (event: PointerEvent) => {
    activeTouchPointers.delete(event.pointerId);
    if (activeTouchPointers.size === 0) {
      isPinching = false;
      lastPinchDistance = 0;
    }
    if (engine.getActivePointerId() !== event.pointerId) {
      return;
    }
    engine.cancelStroke(event.pointerId);
    activeDrawingPointerType = null;
  };

  const handleWheel = (event: WheelEvent) => {
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) {
      return;
    }
    event.preventDefault();
    const scaleFactor = Math.exp(-event.deltaY * 0.002);
    engine.zoomAt(
      engine.getViewport().zoom * scaleFactor,
      event.clientX,
      event.clientY,
    );
  };

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointercancel', handlePointerCancel);
  canvas.addEventListener('lostpointercapture', handleLostPointerCapture);
  canvas.addEventListener('wheel', handleWheel, { passive: false });

  return () => {
    canvas.removeEventListener('pointerdown', handlePointerDown);
    canvas.removeEventListener('pointermove', handlePointerMove);
    canvas.removeEventListener('pointerup', handlePointerUp);
    canvas.removeEventListener('pointercancel', handlePointerCancel);
    canvas.removeEventListener('lostpointercapture', handleLostPointerCapture);
    canvas.removeEventListener('wheel', handleWheel);
    activeTouchPointers.clear();
    activeDrawingPointerType = null;

    const activeId = engine.getActivePointerId();
    if (activeId !== null) {
      safeReleasePointerCapture(canvas, activeId);
    }
    engine.cancelStroke();
  };
}

export interface UseDrawingEngineOptions extends Omit<
  DrawingEngineOptions,
  'surface'
> {
  style?: Partial<BrushStyle>;
}

/**
 * Composes M2.1 useCanvasSurface with a DrawingEngine and Pointer Events lifecycle.
 * Syncs BrushStyle updates without recreating the engine or canvas surface.
 */
export function useDrawingEngine(
  options: UseDrawingEngineOptions = {},
): UseDrawingEngineResult {
  const engineRef = useRef<DrawingEngine | null>(null);
  const initialStyleRef = useRef(options.style);
  initialStyleRef.current = options.style;
  const [history, setHistory] = useState<HistoryAvailability>({
    canUndo: false,
    canRedo: false,
  });
  const [viewport, setViewport] = useState<ViewportTransform>(DEFAULT_VIEWPORT);
  const [gridVisible, setGridVisible] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const { canvasRef } = useCanvasSurface({
    ...options.surfaceOptions,
    onAttach: (surface, canvas) => {
      const style = initialStyleRef.current;
      const engine = new DrawingEngine({
        surface,
        tool: style?.tool ?? options.tool,
        brushColor: style?.color ?? options.brushColor,
        brushSize: style?.size ?? options.brushSize,
        brushOpacity: style?.opacity ?? options.brushOpacity,
        shapeMode: style?.shapeMode ?? options.shapeMode,
        shapeThickness: style?.shapeThickness ?? options.shapeThickness,
        historyLimit: options.historyLimit,
      });
      engineRef.current = engine;
      setHistory(engine.getHistoryAvailability());
      setViewport(engine.getViewport());
      setGridVisible(engine.isGridVisible());
      const unsubscribeHistory = engine.subscribeHistory(setHistory);
      const unsubscribeViewport = engine.subscribeViewport(setViewport);
      const unsubscribeGrid = engine.subscribeGrid(setGridVisible);
      const unbind = bindDrawingPointerEvents(canvas, engine);

      return () => {
        unsubscribeHistory();
        unsubscribeViewport();
        unsubscribeGrid();
        unbind();
        engine.cancelStroke();
        if (engineRef.current === engine) {
          engineRef.current = null;
        }
      };
    },
  });

  const getEngine = useCallback(() => engineRef.current, []);
  const undo = useCallback(() => engineRef.current?.undo() ?? false, []);
  const redo = useCallback(() => engineRef.current?.redo() ?? false, []);
  const clear = useCallback(() => engineRef.current?.clear() ?? false, []);
  const zoomIn = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.zoomAt(engine.getViewport().zoom + ZOOM_STEP);
  }, []);
  const zoomOut = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.zoomAt(engine.getViewport().zoom - ZOOM_STEP);
  }, []);
  const resetViewport = useCallback(() => {
    engineRef.current?.resetViewport();
  }, []);
  const toggleGrid = useCallback(
    () => engineRef.current?.toggleGrid() ?? false,
    [],
  );
  const exportPng = useCallback(async (filename?: string) => {
    const engine = engineRef.current;
    if (!engine) {
      setExportError('Drawing canvas is not ready for export.');
      return false;
    }
    try {
      setExportError(null);
      await engine.downloadPng(filename);
      return true;
    } catch (error) {
      setExportError(getErrorMessage(error, 'Failed to export PNG.'));
      return false;
    }
  }, []);

  const styleTool = options.style?.tool;
  const styleColor = options.style?.color;
  const styleSize = options.style?.size;
  const styleOpacity = options.style?.opacity;
  const styleShapeMode = options.style?.shapeMode;
  const styleShapeThickness = options.style?.shapeThickness;

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) {
      return;
    }
    engine.setBrushStyle({
      tool: styleTool,
      color: styleColor,
      size: styleSize,
      opacity: styleOpacity,
      shapeMode: styleShapeMode,
      shapeThickness: styleShapeThickness,
    });
  }, [
    styleTool,
    styleColor,
    styleSize,
    styleOpacity,
    styleShapeMode,
    styleShapeThickness,
  ]);

  return {
    canvasRef,
    getEngine,
    history,
    viewport,
    gridVisible,
    exportError,
    undo,
    redo,
    clear,
    zoomIn,
    zoomOut,
    resetViewport,
    toggleGrid,
    exportPng,
  };
}
