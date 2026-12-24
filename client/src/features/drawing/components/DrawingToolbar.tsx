import { useState, type ReactNode } from 'react';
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
import { StudioButton } from '../../../components/ui';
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
  rightRailFooter?: ReactNode;
}

/**
 * Accessible brush, shape, history, viewport, grid, and export toolbar rendered
 * as Concept B left tool rail and right pigments/properties rail.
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
  rightRailFooter,
}: DrawingToolbarProps) {
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [isToolsCollapsedMobile, setIsToolsCollapsedMobile] = useState(true);
  const [isPropsCollapsedMobile, setIsPropsCollapsedMobile] = useState(true);

  return (
    <div
      className="studio-drawing-toolbar"
      role="toolbar"
      aria-label="Drawing tools"
      data-testid="drawing-toolbar"
    >
      {/* Mobile-only floating toggle for Left Tool Rail */}
      <button
        type="button"
        className="studio-mobile-rail-toggle studio-mobile-rail-toggle--tools"
        aria-expanded={!isToolsCollapsedMobile}
        aria-label={
          isToolsCollapsedMobile
            ? 'Expand drawing tools'
            : 'Collapse drawing tools'
        }
        data-testid="mobile-toggle-tools-btn"
        onClick={() => setIsToolsCollapsedMobile((prev) => !prev)}
      >
        <span>{isToolsCollapsedMobile ? 'Tools' : 'Hide Tools'}</span>
      </button>

      {/* Left Floating Tool Rail */}
      <aside
        className={`studio-tool-rail ${isToolsCollapsedMobile ? 'is-mobile-collapsed' : 'is-mobile-expanded'}`}
        aria-label="Tool rail"
      >
        <div
          className="studio-tool-rail__group"
          role="group"
          aria-label="Tool selection"
        >
          <button
            type="button"
            className={`studio-tool-btn ${style.tool === 'brush' ? 'is-active' : ''}`}
            aria-pressed={style.tool === 'brush'}
            aria-label="Brush"
            title="Brush (B)"
            data-testid="tool-brush"
            onClick={() => onChange({ tool: 'brush' })}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08" />
              <path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z" />
            </svg>
          </button>

          <button
            type="button"
            className={`studio-tool-btn ${style.tool === 'eraser' ? 'is-active' : ''}`}
            aria-pressed={style.tool === 'eraser'}
            aria-label="Eraser"
            title="Eraser (E)"
            data-testid="tool-eraser"
            onClick={() => onChange({ tool: 'eraser' })}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
              <path d="M22 21H7" />
              <path d="m5 11 9 9" />
            </svg>
          </button>

          <button
            type="button"
            className={`studio-tool-btn ${style.tool === 'line' ? 'is-active' : ''}`}
            aria-pressed={style.tool === 'line'}
            aria-label="Line"
            title="Line"
            data-testid="tool-line"
            onClick={() => onChange({ tool: 'line' })}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <line x1="5" y1="19" x2="19" y2="5" />
            </svg>
          </button>

          <button
            type="button"
            className={`studio-tool-btn ${style.tool === 'rectangle' ? 'is-active' : ''}`}
            aria-pressed={style.tool === 'rectangle'}
            aria-label="Rectangle"
            title="Rectangle"
            data-testid="tool-rectangle"
            onClick={() => onChange({ tool: 'rectangle' })}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="4" y="5" width="16" height="14" rx="2" />
            </svg>
          </button>

          <button
            type="button"
            className={`studio-tool-btn ${style.tool === 'circle' ? 'is-active' : ''}`}
            aria-pressed={style.tool === 'circle'}
            aria-label="Circle"
            title="Circle"
            data-testid="tool-circle"
            onClick={() => onChange({ tool: 'circle' })}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="8" />
            </svg>
          </button>
        </div>

        <span className="studio-tool-rail__divider" aria-hidden="true" />

        <div
          className="studio-tool-rail__group"
          role="group"
          aria-label="Shape mode"
        >
          {SHAPE_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className={`studio-tool-btn studio-tool-btn--mode ${style.shapeMode === mode ? 'is-active' : ''}`}
              aria-pressed={style.shapeMode === mode}
              aria-label={`Shape mode: ${SHAPE_MODE_LABELS[mode]}`}
              title={`${SHAPE_MODE_LABELS[mode]} mode`}
              data-testid={`shape-mode-${mode}`}
              onClick={() => onChange({ shapeMode: mode })}
            >
              {mode === 'outline' ? (
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  aria-hidden="true"
                >
                  <rect x="4" y="4" width="16" height="16" rx="2" />
                </svg>
              ) : mode === 'fill' ? (
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <rect x="4" y="4" width="16" height="16" rx="2" />
                </svg>
              ) : (
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  aria-hidden="true"
                >
                  <rect x="4" y="4" width="16" height="16" rx="2" />
                  <rect
                    x="8"
                    y="8"
                    width="8"
                    height="8"
                    rx="1"
                    fill="currentColor"
                  />
                </svg>
              )}
            </button>
          ))}
        </div>
      </aside>

      {/* Mobile-only floating toggle for Right Pigments & Settings Rail */}
      <button
        type="button"
        className="studio-mobile-rail-toggle studio-mobile-rail-toggle--props"
        aria-expanded={!isPropsCollapsedMobile}
        aria-label={
          isPropsCollapsedMobile
            ? 'Expand brush and color settings'
            : 'Collapse brush and color settings'
        }
        data-testid="mobile-toggle-props-btn"
        onClick={() => setIsPropsCollapsedMobile((prev) => !prev)}
      >
        <span
          className="studio-mobile-rail-toggle__swatch"
          style={{ backgroundColor: style.color }}
          aria-hidden="true"
        />
        <span>{isPropsCollapsedMobile ? 'Brush & Colors' : 'Hide'}</span>
      </button>

      {/* Right Floating Pigments, Settings & Quick Chat Rail */}
      <aside
        className={`studio-props-rail ${isPropsCollapsedMobile ? 'is-mobile-collapsed' : 'is-mobile-expanded'}`}
        aria-label="Pigments and settings"
      >
        <div className="studio-props-rail__pigments">
          <div role="group" aria-label="Brush color">
            <span className="studio-props-rail__label">Pigments</span>
            <div className="studio-pigment-grid">
              {PRESET_BRUSH_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`studio-pigment-swatch ${
                    style.color === hex ? 'is-active' : ''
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
            <div className="studio-pigment-custom">
              <label className="studio-hint" htmlFor="brush-color-input">
                Custom pigment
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
          </div>

          <span className="studio-props-rail__divider" aria-hidden="true" />

          <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
            <label className="studio-slider-row" htmlFor="brush-size-slider">
              <span className="studio-slider-row__head">
                <span>Size</span>
                <strong className="studio-slider-row__val">
                  {style.size}px
                </strong>
              </span>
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
              className="studio-slider-row"
              htmlFor="shape-thickness-slider"
            >
              <span className="studio-slider-row__head">
                <span>Shape</span>
                <strong className="studio-slider-row__val">
                  {style.shapeThickness}px
                </strong>
              </span>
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

            <label className="studio-slider-row" htmlFor="brush-opacity-slider">
              <span className="studio-slider-row__head">
                <span>Opacity</span>
                <strong className="studio-slider-row__val">
                  {style.opacity}%
                </strong>
              </span>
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

          <span className="studio-props-rail__divider" aria-hidden="true" />

          <div
            className="studio-history-row"
            role="group"
            aria-label="History actions"
          >
            <button
              type="button"
              className="studio-tool-btn"
              disabled={!canUndo}
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              data-testid="btn-undo"
              onClick={() => onUndo?.()}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M9 14 4 9l5-5" />
                <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
              </svg>
            </button>

            <button
              type="button"
              className="studio-tool-btn"
              disabled={!canRedo}
              aria-label="Redo"
              title="Redo (Ctrl+Y)"
              data-testid="btn-redo"
              onClick={() => onRedo?.()}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m15 14 5-5-5-5" />
                <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13" />
              </svg>
            </button>

            <button
              type="button"
              className="studio-tool-btn studio-tool-btn--danger"
              aria-label="Clear canvas"
              title="Clear canvas"
              data-testid="btn-clear"
              onClick={() => setConfirmingClear(true)}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 6h18" />
                <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
              </svg>
            </button>
          </div>

          {confirmingClear ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
              }}
              role="group"
              aria-label="Confirm clear canvas"
            >
              <StudioButton
                variant="danger"
                size="sm"
                data-testid="btn-confirm-clear"
                onClick={() => {
                  onClear?.();
                  setConfirmingClear(false);
                }}
              >
                Confirm Clear
              </StudioButton>
              <StudioButton
                variant="neutral"
                size="sm"
                data-testid="btn-cancel-clear"
                onClick={() => setConfirmingClear(false)}
              >
                Cancel
              </StudioButton>
            </div>
          ) : null}

          <span className="studio-props-rail__divider" aria-hidden="true" />

          <div
            className="studio-viewport-row"
            role="group"
            aria-label="Zoom controls"
          >
            <div className="studio-zoom-group">
              <button
                type="button"
                className="studio-zoom-btn"
                disabled={zoom <= MIN_CANVAS_ZOOM}
                aria-label="Zoom out"
                data-testid="btn-zoom-out"
                onClick={() => onZoomOut?.()}
              >
                −
              </button>
              <span
                className="studio-zoom-val"
                aria-live="polite"
                data-testid="zoom-level"
              >
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                className="studio-zoom-btn"
                disabled={zoom >= MAX_CANVAS_ZOOM}
                aria-label="Zoom in"
                data-testid="btn-zoom-in"
                onClick={() => onZoomIn?.()}
              >
                +
              </button>
            </div>

            <StudioButton
              variant="neutral"
              size="sm"
              disabled={isDefaultViewport}
              data-testid="btn-zoom-reset"
              onClick={() => onResetViewport?.()}
            >
              Reset View
            </StudioButton>
          </div>

          <div
            className="studio-overlay-actions"
            role="group"
            aria-label="Overlay and export"
          >
            <button
              type="button"
              className={`studio-tool-btn ${gridVisible ? 'is-active' : ''}`}
              aria-pressed={gridVisible}
              aria-label="Toggle Grid"
              title="Toggle Grid"
              data-testid="btn-toggle-grid"
              onClick={() => onToggleGrid?.()}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
              </svg>
              <span>Grid</span>
            </button>

            {allowExport ? (
              <button
                type="button"
                className="studio-tool-btn"
                aria-label="Export PNG"
                title="Export PNG"
                data-testid="btn-export-png"
                onClick={() => onExportPng?.()}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                <span>PNG</span>
              </button>
            ) : null}
          </div>
        </div>

        {rightRailFooter ? (
          <>
            <span className="studio-props-rail__divider" aria-hidden="true" />
            <div className="studio-props-rail__chat">{rightRailFooter}</div>
          </>
        ) : null}
      </aside>

      {/* Mobile-only Bottom-Right Floating Zoom Dock */}
      <div
        className="studio-mobile-zoom-dock"
        role="group"
        aria-label="Mobile zoom controls"
        data-testid="mobile-zoom-dock"
      >
        <button
          type="button"
          className="studio-zoom-btn"
          disabled={zoom <= MIN_CANVAS_ZOOM}
          aria-label="Zoom out"
          onClick={() => onZoomOut?.()}
        >
          −
        </button>
        <span className="studio-zoom-val" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="studio-zoom-btn"
          disabled={zoom >= MAX_CANVAS_ZOOM}
          aria-label="Zoom in"
          onClick={() => onZoomIn?.()}
        >
          +
        </button>
        {!isDefaultViewport ? (
          <button
            type="button"
            className="studio-zoom-btn studio-zoom-btn--reset"
            aria-label="Reset zoom"
            onClick={() => onResetViewport?.()}
          >
            1:1
          </button>
        ) : null}
      </div>
    </div>
  );
}
