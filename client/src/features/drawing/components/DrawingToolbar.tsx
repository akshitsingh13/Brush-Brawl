import { useState } from 'react';
import {
  DEFAULT_CANVAS_ZOOM,
  MAX_BRUSH_OPACITY,
  MAX_BRUSH_SIZE,
  MAX_CANVAS_ZOOM,
  MAX_SHAPE_THICKNESS,
  MIN_BRUSH_OPACITY,
  MIN_BRUSH_SIZE,
  MIN_CANVAS_ZOOM,
  MIN_SHAPE_THICKNESS,
  PRESET_BRUSH_COLORS,
  SHAPE_MODES,
} from '@draw-battle/shared';
import type { BrushStyle, ShapeMode } from '../tools/brush';

const SHAPE_MODE_LABELS: Record<ShapeMode, string> = {
  outline: 'Outline',
  fill: 'Fill',
  both: 'Both',
};

export interface DrawingToolbarProps {
  style: BrushStyle;
  onChange: (partial: Partial<BrushStyle>) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onClear?: () => void;
  zoom?: number;
  isDefaultViewport?: boolean;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onResetViewport?: () => void;
  gridVisible?: boolean;
  onToggleGrid?: () => void;
  onExportPng?: () => void;
  allowExport?: boolean;
}

/**
 * Accessible brush, shape, history, viewport, grid, and export toolbar synchronized with DrawingEngine settings.
 */
export function DrawingToolbar({
  style,
  onChange,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onClear,
  zoom = DEFAULT_CANVAS_ZOOM,
  isDefaultViewport = true,
  onZoomIn,
  onZoomOut,
  onResetViewport,
  gridVisible = false,
  onToggleGrid,
  onExportPng,
  allowExport = true,
}: DrawingToolbarProps) {
  const [confirmingClear, setConfirmingClear] = useState(false);
  return (
    <div
      className="drawing-toolbar"
      role="toolbar"
      aria-label="Drawing tools"
      data-testid="drawing-toolbar"
    >
      <div
        className="drawing-toolbar-group"
        role="group"
        aria-label="Tool selection"
      >
        <button
          type="button"
          className={`btn btn-sm ${
            style.tool === 'brush' ? 'btn-primary' : 'btn-tertiary'
          }`}
          aria-pressed={style.tool === 'brush'}
          data-testid="tool-brush"
          onClick={() => onChange({ tool: 'brush' })}
        >
          Brush
        </button>
        <button
          type="button"
          className={`btn btn-sm ${
            style.tool === 'eraser' ? 'btn-primary' : 'btn-tertiary'
          }`}
          aria-pressed={style.tool === 'eraser'}
          data-testid="tool-eraser"
          onClick={() => onChange({ tool: 'eraser' })}
        >
          Eraser
        </button>
        <button
          type="button"
          className={`btn btn-sm ${
            style.tool === 'line' ? 'btn-primary' : 'btn-tertiary'
          }`}
          aria-pressed={style.tool === 'line'}
          data-testid="tool-line"
          onClick={() => onChange({ tool: 'line' })}
        >
          Line
        </button>
        <button
          type="button"
          className={`btn btn-sm ${
            style.tool === 'rectangle' ? 'btn-primary' : 'btn-tertiary'
          }`}
          aria-pressed={style.tool === 'rectangle'}
          data-testid="tool-rectangle"
          onClick={() => onChange({ tool: 'rectangle' })}
        >
          Rectangle
        </button>
        <button
          type="button"
          className={`btn btn-sm ${
            style.tool === 'circle' ? 'btn-primary' : 'btn-tertiary'
          }`}
          aria-pressed={style.tool === 'circle'}
          data-testid="tool-circle"
          onClick={() => onChange({ tool: 'circle' })}
        >
          Circle
        </button>
      </div>

      <div
        className="drawing-toolbar-group"
        role="group"
        aria-label="Brush color"
      >
        <div className="color-swatches">
          {PRESET_BRUSH_COLORS.map((hex) => (
            <button
              key={hex}
              type="button"
              className={`color-swatch ${
                style.color === hex ? 'color-swatch--active' : ''
              }`}
              style={{ backgroundColor: hex }}
              aria-label={`Color ${hex}`}
              aria-pressed={style.color === hex}
              onClick={() =>
                onChange({
                  color: hex,
                  ...(style.tool === 'eraser' ? { tool: 'brush' } : {}),
                })
              }
            />
          ))}
        </div>
        <label className="sr-only" htmlFor="brush-color-input">
          Custom brush color
        </label>
        <input
          id="brush-color-input"
          type="color"
          className="color-picker-input"
          value={style.color}
          aria-label="Custom brush color"
          data-testid="brush-color-input"
          onChange={(e) =>
            onChange({
              color: e.target.value,
              ...(style.tool === 'eraser' ? { tool: 'brush' } : {}),
            })
          }
        />
      </div>

      <div
        className="drawing-toolbar-group"
        role="group"
        aria-label="Shape mode"
      >
        {SHAPE_MODES.map((mode) => (
          <button
            key={mode}
            type="button"
            className={`btn btn-sm ${
              style.shapeMode === mode ? 'btn-primary' : 'btn-tertiary'
            }`}
            aria-pressed={style.shapeMode === mode}
            data-testid={`shape-mode-${mode}`}
            onClick={() => onChange({ shapeMode: mode })}
          >
            {SHAPE_MODE_LABELS[mode]}
          </button>
        ))}
      </div>

      <div className="drawing-toolbar-sliders">
        <label className="drawing-slider-label" htmlFor="brush-size-slider">
          <span>Size</span>
          <strong className="numeric-value">{style.size}px</strong>
          <input
            id="brush-size-slider"
            type="range"
            min={MIN_BRUSH_SIZE}
            max={MAX_BRUSH_SIZE}
            value={style.size}
            data-testid="brush-size-slider"
            onChange={(e) => onChange({ size: Number(e.target.value) })}
          />
        </label>

        <label
          className="drawing-slider-label"
          htmlFor="shape-thickness-slider"
        >
          <span>Shape</span>
          <strong className="numeric-value">{style.shapeThickness}px</strong>
          <input
            id="shape-thickness-slider"
            type="range"
            min={MIN_SHAPE_THICKNESS}
            max={MAX_SHAPE_THICKNESS}
            value={style.shapeThickness}
            data-testid="shape-thickness-slider"
            onChange={(e) =>
              onChange({ shapeThickness: Number(e.target.value) })
            }
          />
        </label>

        <label className="drawing-slider-label" htmlFor="brush-opacity-slider">
          <span>Opacity</span>
          <strong className="numeric-value">{style.opacity}%</strong>
          <input
            id="brush-opacity-slider"
            type="range"
            min={MIN_BRUSH_OPACITY}
            max={MAX_BRUSH_OPACITY}
            value={style.opacity}
            data-testid="brush-opacity-slider"
            onChange={(e) => onChange({ opacity: Number(e.target.value) })}
          />
        </label>
      </div>

      <div
        className="drawing-toolbar-group"
        role="group"
        aria-label="History actions"
      >
        <button
          type="button"
          className="btn btn-tertiary btn-sm"
          disabled={!canUndo}
          data-testid="btn-undo"
          onClick={() => onUndo?.()}
        >
          Undo
        </button>
        <button
          type="button"
          className="btn btn-tertiary btn-sm"
          disabled={!canRedo}
          data-testid="btn-redo"
          onClick={() => onRedo?.()}
        >
          Redo
        </button>

        {confirmingClear ? (
          <div
            className="confirm-inline"
            role="group"
            aria-label="Confirm clear canvas"
          >
            <button
              type="button"
              className="btn btn-destructive btn-sm"
              data-testid="btn-confirm-clear"
              onClick={() => {
                onClear?.();
                setConfirmingClear(false);
              }}
            >
              Confirm Clear
            </button>
            <button
              type="button"
              className="btn btn-tertiary btn-sm"
              data-testid="btn-cancel-clear"
              onClick={() => setConfirmingClear(false)}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-tertiary btn-sm"
            data-testid="btn-clear"
            onClick={() => setConfirmingClear(true)}
          >
            Clear
          </button>
        )}
      </div>

      <div
        className="drawing-toolbar-group"
        role="group"
        aria-label="Zoom controls"
      >
        <button
          type="button"
          className="btn btn-tertiary btn-sm"
          disabled={zoom <= MIN_CANVAS_ZOOM}
          aria-label="Zoom out"
          data-testid="btn-zoom-out"
          onClick={() => onZoomOut?.()}
        >
          -
        </button>
        <span
          className="numeric-value"
          aria-live="polite"
          data-testid="zoom-level"
        >
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="btn btn-tertiary btn-sm"
          disabled={zoom >= MAX_CANVAS_ZOOM}
          aria-label="Zoom in"
          data-testid="btn-zoom-in"
          onClick={() => onZoomIn?.()}
        >
          +
        </button>
        <button
          type="button"
          className="btn btn-tertiary btn-sm"
          disabled={isDefaultViewport}
          data-testid="btn-zoom-reset"
          onClick={() => onResetViewport?.()}
        >
          Reset View
        </button>
      </div>

      <div
        className="drawing-toolbar-group"
        role="group"
        aria-label="Overlay and export"
      >
        <button
          type="button"
          className={`btn btn-sm ${gridVisible ? 'btn-primary' : 'btn-tertiary'}`}
          aria-pressed={gridVisible}
          data-testid="btn-toggle-grid"
          onClick={() => onToggleGrid?.()}
        >
          Grid
        </button>
        {allowExport ? (
          <button
            type="button"
            className="btn btn-tertiary btn-sm"
            data-testid="btn-export-png"
            onClick={() => onExportPng?.()}
          >
            Export PNG
          </button>
        ) : null}
      </div>
    </div>
  );
}
