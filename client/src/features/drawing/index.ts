export {
  CanvasSurface,
  type CanvasSurfaceOptions,
} from './canvas/CanvasSurface';
export {
  clampDpr,
  clampLogicalPoint,
  clampViewport,
  clampZoom,
  computeDisplayMetrics,
  DEFAULT_VIEWPORT,
  displayToLogical,
  logicalToDisplay,
  logicalToNormalized,
  logicalToScreenWithViewport,
  normalizedToLogical,
  panByDisplayDelta,
  resampleStrokePoints,
  screenToLogicalWithViewport,
  zoomAtPoint,
  type DisplayMetrics,
  type DisplayRect,
  type LogicalDimensions,
  type LogicalPoint,
  type ViewportTransform,
} from './canvas/coordinates';
export {
  DrawingEngine,
  type CommittedDrawingCommand,
  type DrawingEngineOptions,
  type PointerSample,
} from './canvas/DrawingEngine';
export { canvasToPngBlob, downloadBlobAsFile } from './canvas/export';
export {
  HistoryManager,
  type HistoryAvailability,
} from './canvas/HistoryManager';
export { replayDrawingOperations } from './canvas/replay';
export {
  ActiveMatchScreen,
  type ActiveMatchScreenProps,
} from './components/ActiveMatchScreen';
export {
  DrawingCanvas,
  type DrawingCanvasProps,
} from './components/DrawingCanvas';
export {
  DrawingToolbar,
  type DrawingToolbarProps,
} from './components/DrawingToolbar';
export {
  DrawingWorkspace,
  type DrawingWorkspaceProps,
} from './components/DrawingWorkspace';
export {
  MatchCompletionCard,
  type MatchCompletionCardProps,
} from './components/MatchCompletionCard';
export {
  RoundRevealPanel,
  type RoundRevealPanelProps,
} from './components/RoundRevealPanel';
export {
  bindMatchProgressionListeners,
  INITIAL_MATCH_PROGRESSION_STATE,
  MatchProgressionCoordinator,
  useMatchProgression,
  type MatchProgressionPhase,
  type MatchProgressionState,
  type MatchProgressionTransport,
  type UseMatchProgressionOptions,
} from './hooks/useMatchProgression';
export {
  hasDisconnectedOpponent,
  INITIAL_MATCH_RECOVERY_STATE,
  MatchRecoveryCoordinator,
  useMatchRecovery,
  type ClientMatchRecoveryTransport,
  type MatchRecoveryClientState,
  type MatchRecoveryStatus,
  type UseMatchRecoveryOptions,
} from './hooks/useMatchRecovery';
export {
  bindRoundResultListener,
  INITIAL_ROUND_RESULT_STATE,
  RoundResultCoordinator,
  useRoundResult,
  type RoundResultState,
  type RoundResultStatus,
  type RoundResultTransport,
  type UseRoundResultOptions,
} from './hooks/useRoundResult';
export {
  bindRoundRevealListener,
  INITIAL_ROUND_REVEAL_STATE,
  RoundRevealCoordinator,
  useRoundReveal,
  type RoundRevealState,
  type RoundRevealStatus,
  type RoundRevealTransport,
  type UseRoundRevealOptions,
} from './hooks/useRoundReveal';
export {
  useCanvasSurface,
  type UseCanvasSurfaceOptions,
  type UseCanvasSurfaceResult,
} from './hooks/useCanvasSurface';
export {
  useDrawingSync,
  type UseDrawingSyncOptions,
  type UseDrawingSyncResult,
} from './hooks/useDrawingSync';
export {
  DrawingRecoveryCoordinator,
  type DraftRecoveryStatus,
  type DrawingRecoveryCoordinatorDeps,
  type DrawingRecoveryResult,
  type DrawingRecoveryScope,
  type DrawingRecoveryState,
  type DrawingRecoveryStatus,
  type DrawingRecoveryTransport,
} from './sync/DrawingRecoveryCoordinator';
export {
  DrawingSyncController,
  type DrawingRoundContext,
  type DrawingSyncControllerOptions,
  type DrawingSyncSocket,
  type DrawingSyncState,
  type DrawingSyncStatus,
} from './sync/DrawingSyncController';
export {
  bindDrawingPointerEvents,
  useDrawingEngine,
  type UseDrawingEngineOptions,
  type UseDrawingEngineResult,
} from './hooks/useDrawingEngine';
export {
  BRUSH_SIZE_SHORTCUT_STEP,
  handleDrawingShortcutKeyDown,
  isEditableShortcutTarget,
  useDrawingShortcuts,
  type DrawingShortcutOptions,
  type ShortcutKeyEventLike,
} from './hooks/useDrawingShortcuts';
export {
  clampBrushOpacity,
  clampBrushSize,
  clampShapeThickness,
  normalizeBrushColor,
  normalizeDrawingTool,
  normalizeShapeMode,
  type BrushStyle,
  type DrawingTool,
  type ShapeMode,
} from './tools/brush';
export { isShapeTool } from './tools/shapes';
