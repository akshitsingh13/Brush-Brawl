import type { RefObject } from 'react';
import { useDrawingEngine } from '../hooks/useDrawingEngine';

export interface DrawingCanvasProps {
  ariaLabel?: string;
  className?: string;
  canvasRef?: RefObject<HTMLCanvasElement | null>;
}

/**
 * Responsive 4:3 drawing canvas surface backed by a fixed 1200x900 logical canvas
 * with Pointer Events brush drawing.
 */
export function DrawingCanvas({
  ariaLabel = 'Drawing canvas',
  className,
  canvasRef: externalCanvasRef,
}: DrawingCanvasProps) {
  const { canvasRef: internalCanvasRef } = useDrawingEngine();
  const resolvedRef = externalCanvasRef ?? internalCanvasRef;

  return (
    <div
      className={
        className ? `drawing-canvas-frame ${className}` : 'drawing-canvas-frame'
      }
      data-testid="drawing-canvas-frame"
    >
      <canvas
        ref={resolvedRef}
        className="drawing-canvas"
        aria-label={ariaLabel}
        data-testid="drawing-canvas"
      />
    </div>
  );
}
