import {
  DEFAULT_BRUSH_COLOR,
  DEFAULT_BRUSH_OPACITY,
  DEFAULT_BRUSH_SIZE,
  DEFAULT_SHAPE_MODE,
  DEFAULT_SHAPE_THICKNESS,
  type DrawingOperation,
} from '@draw-battle/shared';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { DrawingEngine } from '../canvas/DrawingEngine';
import { useDrawingEngine } from '../hooks/useDrawingEngine';
import { useDrawingShortcuts } from '../hooks/useDrawingShortcuts';
import {
  clampBrushOpacity,
  clampBrushSize,
  clampShapeThickness,
  normalizeBrushColor,
  normalizeDrawingTool,
  normalizeShapeMode,
  type BrushStyle,
} from '../tools/brush';
import { DrawingCanvas } from './DrawingCanvas';
import { DrawingToolbar } from './DrawingToolbar';

export interface DrawingWorkspaceProps {
  className?: string;
  exportFilename?: string;
  allowExport?: boolean;
  initialOperations?: ReadonlyArray<DrawingOperation>;
  onEngineReady?: (engine: DrawingEngine | null) => void;
  rightRailFooter?: ReactNode;
}

/**
 * Combines the reusable DrawingToolbar and DrawingCanvas with synchronized engine settings.
 */
export function DrawingWorkspace({
  className,
  exportFilename,
  allowExport = true,
  initialOperations,
  onEngineReady,
  rightRailFooter,
}: DrawingWorkspaceProps = {}) {
  const [style, setStyle] = useState<BrushStyle>({
    tool: 'brush',
    color: DEFAULT_BRUSH_COLOR,
    size: DEFAULT_BRUSH_SIZE,
    opacity: DEFAULT_BRUSH_OPACITY,
    shapeMode: DEFAULT_SHAPE_MODE,
    shapeThickness: DEFAULT_SHAPE_THICKNESS,
  });

  const {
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
  } = useDrawingEngine({ style });

  const onEngineReadyRef = useRef(onEngineReady);
  onEngineReadyRef.current = onEngineReady;
  const loadedForEngineRef = useRef<DrawingEngine | null>(null);

  useEffect(() => {
    const engine = getEngine();
    if (
      engine &&
      loadedForEngineRef.current !== engine &&
      initialOperations &&
      initialOperations.length > 0
    ) {
      loadedForEngineRef.current = engine;
      engine.loadOperations(initialOperations);
    }
    onEngineReadyRef.current?.(engine);
    return () => {
      onEngineReadyRef.current?.(null);
    };
  }, [getEngine, initialOperations]);

  const isDefaultViewport =
    viewport.zoom === 1 && viewport.panX === 0 && viewport.panY === 0;

  const handleStyleChange = useCallback((partial: Partial<BrushStyle>) => {
    setStyle((prev) => ({
      tool:
        partial.tool !== undefined
          ? normalizeDrawingTool(partial.tool, prev.tool)
          : prev.tool,
      color:
        partial.color !== undefined
          ? normalizeBrushColor(partial.color, prev.color)
          : prev.color,
      size:
        partial.size !== undefined
          ? clampBrushSize(partial.size, prev.size)
          : prev.size,
      opacity:
        partial.opacity !== undefined
          ? clampBrushOpacity(partial.opacity, prev.opacity)
          : prev.opacity,
      shapeMode:
        partial.shapeMode !== undefined
          ? normalizeShapeMode(partial.shapeMode, prev.shapeMode)
          : prev.shapeMode,
      shapeThickness:
        partial.shapeThickness !== undefined
          ? clampShapeThickness(partial.shapeThickness, prev.shapeThickness)
          : prev.shapeThickness,
    }));
  }, []);

  useDrawingShortcuts({
    brushSize: style.size,
    onStyleChange: handleStyleChange,
    onUndo: undo,
    onRedo: redo,
  });

  return (
    <section
      className={
        className
          ? `drawing-workspace drawing-workspace--studio ${className}`
          : 'drawing-workspace drawing-workspace--studio'
      }
      aria-label="Drawing workspace"
      data-testid="drawing-workspace"
    >
      <DrawingToolbar
        style={style}
        onChange={handleStyleChange}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        onUndo={undo}
        onRedo={redo}
        onClear={clear}
        zoom={viewport.zoom}
        isDefaultViewport={isDefaultViewport}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onResetViewport={resetViewport}
        gridVisible={gridVisible}
        onToggleGrid={toggleGrid}
        allowExport={allowExport}
        rightRailFooter={rightRailFooter}
        onExportPng={
          allowExport
            ? () => {
                void exportPng(exportFilename);
              }
            : undefined
        }
      />
      {exportError ? (
        <p role="alert" data-testid="export-error">
          {exportError}
        </p>
      ) : null}
      <DrawingCanvas canvasRef={canvasRef} />
    </section>
  );
}
