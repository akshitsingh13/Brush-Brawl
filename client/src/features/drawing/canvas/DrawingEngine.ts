import {
  DEFAULT_BRUSH_COLOR,
  DEFAULT_BRUSH_OPACITY,
  DEFAULT_BRUSH_SIZE,
  DEFAULT_HISTORY_LIMIT,
  DEFAULT_SHAPE_MODE,
  DEFAULT_SHAPE_THICKNESS,
  DRAWING_SNAPSHOT_VERSION,
  drawingBatchAckSchema,
  drawingSnapshotSchema,
  MAX_DRAWING_OPERATION_POINTS,
  MAX_DRAWING_OPERATIONS_REPLAY,
  storedCommandEntrySchema,
  type DrawingCommandOperation,
  type DrawingOperation,
  type DrawingSnapshot,
  type StoredCommandEntry,
  type StoredDrawableEntry,
} from '@draw-battle/shared';
import { z } from 'zod';
import {
  clampBrushOpacity,
  clampBrushSize,
  clampShapeThickness,
  drawBrushCurve,
  drawBrushDot,
  drawBrushSegment,
  normalizeBrushColor,
  normalizeDrawingTool,
  normalizeShapeMode,
  type BrushStyle,
  type DrawingTool,
  type ShapeMode,
} from '../tools/brush';
import { drawShape, isShapeTool } from '../tools/shapes';
import { CanvasSurface, type CanvasSurfaceOptions } from './CanvasSurface';
import {
  clampLogicalPoint,
  DEFAULT_VIEWPORT,
  logicalToNormalized,
  resampleStrokePoints,
  type LogicalPoint,
  type ViewportTransform,
} from './coordinates';
import { downloadBlobAsFile } from './export';
import { HistoryManager, type HistoryAvailability } from './HistoryManager';
import { renderDrawingOperation, replayDrawingOperations } from './replay';

export interface KnownAcceptedOperation {
  readonly clientOperationId: string;
  readonly sequence: number;
  readonly operation?: DrawingCommandOperation;
}

export interface RestoredSnapshotState {
  readonly lastSequence: number;
  readonly baseCount: number;
  readonly undoableCount: number;
  readonly redoCount: number;
  /**
   * Partial set of accepted operation identities directly represented in
   * snapshot drawable arrays and subsequent recovery commands. Does not
   * include historical undo/redo command IDs at sequence <= snapshot.lastSequence.
   */
  readonly knownAcceptedOperations: ReadonlyArray<KnownAcceptedOperation>;
}

const subsequentCommandsArraySchema = z
  .array(storedCommandEntrySchema)
  .max(MAX_DRAWING_OPERATIONS_REPLAY);

export interface DrawingEngineOptions {
  surface?: CanvasSurface;
  surfaceOptions?: CanvasSurfaceOptions;
  tool?: DrawingTool;
  brushColor?: string;
  brushSize?: number;
  brushOpacity?: number;
  shapeMode?: ShapeMode;
  shapeThickness?: number;
  historyLimit?: number;
}

export interface PointerSample {
  readonly clientX: number;
  readonly clientY: number;
}

export interface CommittedDrawingCommand {
  readonly clientOperationId: string;
  readonly operation: DrawingCommandOperation;
}

let fallbackOpIdCounter = 0;

function generateClientOperationId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `op_${Date.now()}_${fallbackOpIdCounter++}`;
}

/**
 * Framework-independent drawing engine built on top of CanvasSurface.
 *
 * Manages single-pointer active stroke/shape lifecycle, validates tool and style
 * settings, maps client coordinates into canonical 1200x900 logical space,
 * and maintains bounded undo/redo/clear history over committed artwork snapshots.
 */
export class DrawingEngine {
  readonly surface: CanvasSurface;
  private brushStyle: BrushStyle;
  private readonly history: HistoryManager<ImageData>;
  private readonly historyListeners = new Set<
    (availability: HistoryAvailability) => void
  >();
  private lastNotifiedAvailability: HistoryAvailability = {
    canUndo: false,
    canRedo: false,
  };
  private readonly viewportListeners = new Set<
    (viewport: ViewportTransform) => void
  >();
  private lastNotifiedViewport: ViewportTransform = { ...DEFAULT_VIEWPORT };
  private readonly gridListeners = new Set<(visible: boolean) => void>();
  private lastNotifiedGridVisible = false;
  private readonly commandListeners = new Set<
    (command: CommittedDrawingCommand) => void
  >();

  private activePointerId: number | null = null;
  private activeStrokeStyle: BrushStyle | null = null;
  private pendingBeforeSnapshot: ImageData | null = null;
  private committedOperations: DrawingOperation[] = [];
  private undoneOperations: DrawingOperation[] = [];
  private committedEntries: StoredDrawableEntry[] = [];
  private undoneEntries: StoredDrawableEntry[] = [];
  private canonicalSequence = -1;
  private readonly pendingLocalCommandIds = new Set<string>();
  private nextSequence = 0;
  private points: LogicalPoint[] = [];
  private lastLivePoint: LogicalPoint | null = null;
  private lastMidpoint: LogicalPoint | null = null;
  private shapeStart: LogicalPoint | null = null;
  private shapeEnd: LogicalPoint | null = null;
  private destroyed = false;
  private readOnly = false;

  constructor(options: DrawingEngineOptions = {}) {
    this.surface = options.surface ?? new CanvasSurface(options.surfaceOptions);
    this.history = new HistoryManager<ImageData>(
      options.historyLimit ?? DEFAULT_HISTORY_LIMIT,
    );
    this.brushStyle = {
      tool: normalizeDrawingTool(options.tool, 'brush'),
      color: normalizeBrushColor(
        options.brushColor ?? DEFAULT_BRUSH_COLOR,
        DEFAULT_BRUSH_COLOR,
      ),
      size: clampBrushSize(
        options.brushSize ?? DEFAULT_BRUSH_SIZE,
        DEFAULT_BRUSH_SIZE,
      ),
      opacity: clampBrushOpacity(
        options.brushOpacity ?? DEFAULT_BRUSH_OPACITY,
        DEFAULT_BRUSH_OPACITY,
      ),
      shapeMode: normalizeShapeMode(options.shapeMode, DEFAULT_SHAPE_MODE),
      shapeThickness: clampShapeThickness(
        options.shapeThickness ?? DEFAULT_SHAPE_THICKNESS,
        DEFAULT_SHAPE_THICKNESS,
      ),
    };
  }

  attach(displayCanvas: HTMLCanvasElement): () => void {
    return this.surface.attach(displayCanvas);
  }

  resize(cssWidth: number, cssHeight: number, rawDpr?: number) {
    const metrics = this.surface.resize(cssWidth, cssHeight, rawDpr);
    this.notifyViewportListeners();
    return metrics;
  }

  getViewport(): ViewportTransform {
    return this.surface.getViewport();
  }

  setViewport(next: ViewportTransform): ViewportTransform {
    if (this.destroyed) {
      return this.surface.getViewport();
    }
    const updated = this.surface.setViewport(next);
    this.notifyViewportListeners();
    return updated;
  }

  zoomAt(
    targetZoom: number,
    focalClientX?: number,
    focalClientY?: number,
  ): ViewportTransform {
    if (this.destroyed) {
      return this.surface.getViewport();
    }
    const updated = this.surface.zoomAt(targetZoom, focalClientX, focalClientY);
    this.notifyViewportListeners();
    return updated;
  }

  panBy(deltaClientX: number, deltaClientY: number): ViewportTransform {
    if (this.destroyed) {
      return this.surface.getViewport();
    }
    const updated = this.surface.panBy(deltaClientX, deltaClientY);
    this.notifyViewportListeners();
    return updated;
  }

  resetViewport(): ViewportTransform {
    if (this.destroyed) {
      return this.surface.getViewport();
    }
    const updated = this.surface.resetViewport();
    this.notifyViewportListeners();
    return updated;
  }

  subscribeViewport(
    listener: (viewport: ViewportTransform) => void,
  ): () => void {
    this.viewportListeners.add(listener);
    listener(this.surface.getViewport());
    return () => {
      this.viewportListeners.delete(listener);
    };
  }

  private notifyViewportListeners(): void {
    const current = this.surface.getViewport();
    if (
      current.zoom === this.lastNotifiedViewport.zoom &&
      current.panX === this.lastNotifiedViewport.panX &&
      current.panY === this.lastNotifiedViewport.panY
    ) {
      return;
    }
    this.lastNotifiedViewport = current;
    for (const listener of this.viewportListeners) {
      listener(current);
    }
  }

  isGridVisible(): boolean {
    return this.surface.isGridVisible();
  }

  setGridVisible(visible: boolean): boolean {
    if (this.destroyed) {
      return this.surface.isGridVisible();
    }
    const next = this.surface.setGridVisible(visible);
    if (next !== this.lastNotifiedGridVisible) {
      this.lastNotifiedGridVisible = next;
      for (const listener of this.gridListeners) {
        listener(next);
      }
    }
    return next;
  }

  toggleGrid(): boolean {
    return this.setGridVisible(!this.surface.isGridVisible());
  }

  subscribeGrid(listener: (visible: boolean) => void): () => void {
    this.gridListeners.add(listener);
    const current = this.surface.isGridVisible();
    this.lastNotifiedGridVisible = current;
    listener(current);
    return () => {
      this.gridListeners.delete(listener);
    };
  }

  /**
   * Exports the canonical 1200x900 transparent artwork as a PNG Blob,
   * excluding display background, grid overlay, zoom/pan, and UI.
   */
  exportPngBlob(): Promise<Blob> {
    if (this.destroyed) {
      return Promise.reject(
        new Error('Cannot export from a destroyed DrawingEngine.'),
      );
    }
    return this.surface.exportPngBlob();
  }

  /**
   * Exports the canonical 1200x900 artwork as PNG and triggers a browser download.
   */
  async downloadPng(filename?: string): Promise<void> {
    const blob = await this.exportPngBlob();
    downloadBlobAsFile(blob, filename);
  }

  /**
   * Updates tool/brush settings for subsequent operations without recreating
   * the engine or altering any active in-progress stroke or shape preview.
   */
  setBrushStyle(partial: Partial<BrushStyle>): BrushStyle {
    this.brushStyle = {
      tool:
        partial.tool !== undefined
          ? normalizeDrawingTool(partial.tool, this.brushStyle.tool)
          : this.brushStyle.tool,
      color:
        partial.color !== undefined
          ? normalizeBrushColor(partial.color, this.brushStyle.color)
          : this.brushStyle.color,
      size:
        partial.size !== undefined
          ? clampBrushSize(partial.size, this.brushStyle.size)
          : this.brushStyle.size,
      opacity:
        partial.opacity !== undefined
          ? clampBrushOpacity(partial.opacity, this.brushStyle.opacity)
          : this.brushStyle.opacity,
      shapeMode:
        partial.shapeMode !== undefined
          ? normalizeShapeMode(partial.shapeMode, this.brushStyle.shapeMode)
          : this.brushStyle.shapeMode,
      shapeThickness:
        partial.shapeThickness !== undefined
          ? clampShapeThickness(
              partial.shapeThickness,
              this.brushStyle.shapeThickness,
            )
          : this.brushStyle.shapeThickness,
    };
    return { ...this.brushStyle };
  }

  getBrushStyle(): BrushStyle {
    return { ...this.brushStyle };
  }

  isStrokeActive(): boolean {
    return this.activePointerId !== null;
  }

  getActivePointerId(): number | null {
    return this.activePointerId;
  }

  getActivePointCount(): number {
    return this.points.length;
  }

  canUndo(): boolean {
    return this.history.canUndo();
  }

  canRedo(): boolean {
    return this.history.canRedo();
  }

  getHistoryCounts(): { readonly undo: number; readonly redo: number } {
    return {
      undo: this.history.getUndoCount(),
      redo: this.history.getRedoCount(),
    };
  }

  getHistoryAvailability(): HistoryAvailability {
    return this.history.getAvailability();
  }

  getOperations(): readonly DrawingOperation[] {
    return [...this.committedOperations];
  }

  getCanonicalSequence(): number {
    return this.canonicalSequence;
  }

  hasPendingLocalCommands(): boolean {
    return this.pendingLocalCommandIds.size > 0;
  }

  /**
   * Confirms locally created commands using a validated server `drawing:batch`
   * acknowledgement. Only advances `canonicalSequence` when the accepted
   * entries contiguously cover `canonicalSequence + 1 .. lastAcceptedSequence`
   * and every newly accepted `clientOperationId` matches a pending local command.
   * Returns `true` when no unconfirmed local commands remain.
   */
  confirmAcceptedBatch(rawAck: unknown): boolean {
    if (this.destroyed) {
      throw new Error(
        'Cannot confirm batch acknowledgement on a destroyed DrawingEngine.',
      );
    }

    const ack = drawingBatchAckSchema.parse(rawAck);
    if (ack.lastAcceptedSequence < this.canonicalSequence) {
      throw new RangeError(
        `Cannot regress canonical sequence (${ack.lastAcceptedSequence}) behind (${this.canonicalSequence}).`,
      );
    }

    const seenIds = new Set<string>();
    const seenSequences = new Set<number>();
    const newSequences: number[] = [];
    const confirmedIds: string[] = [];

    for (const item of ack.accepted) {
      if (seenIds.has(item.clientOperationId)) {
        throw new Error(
          `Duplicate clientOperationId "${item.clientOperationId}" in batch acknowledgement.`,
        );
      }
      if (seenSequences.has(item.sequence)) {
        throw new Error(
          `Duplicate sequence (${item.sequence}) in batch acknowledgement.`,
        );
      }
      if (item.sequence > ack.lastAcceptedSequence) {
        throw new RangeError(
          `Accepted sequence (${item.sequence}) exceeds lastAcceptedSequence (${ack.lastAcceptedSequence}).`,
        );
      }
      seenIds.add(item.clientOperationId);
      seenSequences.add(item.sequence);

      if (item.sequence > this.canonicalSequence) {
        if (!this.pendingLocalCommandIds.has(item.clientOperationId)) {
          throw new Error(
            `Batch acknowledgement references unknown or non-pending local command "${item.clientOperationId}".`,
          );
        }
        newSequences.push(item.sequence);
        confirmedIds.push(item.clientOperationId);
      }
    }

    if (ack.lastAcceptedSequence > this.canonicalSequence) {
      newSequences.sort((a, b) => a - b);
      let expected = this.canonicalSequence + 1;
      for (const seq of newSequences) {
        if (seq !== expected) {
          throw new Error(
            `Batch acknowledgement sequence gap: expected ${expected}, received ${seq}.`,
          );
        }
        expected++;
      }
      if (expected - 1 !== ack.lastAcceptedSequence) {
        throw new Error(
          `Batch acknowledgement does not cover lastAcceptedSequence (${ack.lastAcceptedSequence}).`,
        );
      }
    }

    for (const id of confirmedIds) {
      this.pendingLocalCommandIds.delete(id);
    }
    if (ack.lastAcceptedSequence > this.canonicalSequence) {
      this.canonicalSequence = ack.lastAcceptedSequence;
    }
    if (this.nextSequence <= this.canonicalSequence) {
      this.nextSequence = this.canonicalSequence + 1;
    }

    return this.pendingLocalCommandIds.size === 0;
  }

  /**
   * Validates and replays normalized operations onto the canonical canvas,
   * replacing current artwork and resetting snapshot undo/redo stacks.
   */
  loadOperations(rawOperations: unknown): DrawingOperation[] {
    this.cancelStroke();
    const ordered = replayDrawingOperations(this.surface, rawOperations);
    this.committedOperations = [...ordered];
    this.undoneOperations = [];
    this.committedEntries = ordered.map((operation) => ({
      clientOperationId: generateClientOperationId(),
      sequence: operation.sequence,
      operation,
    }));
    this.undoneEntries = [];
    const maxSeq = ordered.reduce(
      (max, op) => (op.sequence > max ? op.sequence : max),
      -1,
    );
    this.nextSequence = maxSeq + 1;
    this.canonicalSequence = -1;
    this.pendingLocalCommandIds.clear();
    this.history.clearAll();
    this.notifyHistoryListeners();
    return ordered;
  }

  /**
   * Restores a cold-start `drawing:sync` delta response beginning at sequence -1
   * by delegating to `loadSnapshotState()` with an empty initial snapshot.
   */
  loadColdStartDelta(
    rawOperations: unknown,
    metadata?: { roomId?: string; roundId?: string; guestId?: string },
  ): RestoredSnapshotState {
    const emptySnapshot: DrawingSnapshot = {
      version: DRAWING_SNAPSHOT_VERSION,
      roomId: metadata?.roomId?.trim() || 'cold-start',
      roundId: metadata?.roundId?.trim() || 'cold-start',
      guestId: metadata?.guestId?.trim() || 'cold-start',
      lastSequence: -1,
      baseOperations: [],
      undoableOperations: [],
      redoOperations: [],
      createdAt: new Date().toISOString(),
    };
    return this.loadSnapshotState(emptySnapshot, rawOperations);
  }

  /**
   * Atomically validates and applies incremental canonical server delta
   * operations strictly contiguous after `this.canonicalSequence`.
   * Rejects if the engine currently has unconfirmed local commands.
   */
  applyDeltaOperations(rawOperations: unknown): RestoredSnapshotState {
    if (this.destroyed) {
      throw new Error(
        'Cannot apply delta operations into a destroyed DrawingEngine.',
      );
    }
    if (this.pendingLocalCommandIds.size > 0) {
      throw new Error(
        'Cannot apply canonical delta operations while engine has unconfirmed local commands.',
      );
    }

    const deltaOperations: StoredCommandEntry[] =
      subsequentCommandsArraySchema.parse(rawOperations ?? []);

    const undoCount = this.history.getUndoCount();
    const baseCount = Math.max(0, this.committedEntries.length - undoCount);
    const workingBase = this.committedEntries
      .slice(0, baseCount)
      .map((entry) => ({ ...entry }));
    const workingUndoable = this.committedEntries
      .slice(baseCount)
      .map((entry) => ({ ...entry }));
    const workingRedo = this.undoneEntries.map((entry) => ({ ...entry }));

    if (deltaOperations.length === 0) {
      return {
        lastSequence: this.canonicalSequence,
        baseCount: workingBase.length,
        undoableCount: workingUndoable.length,
        redoCount: workingRedo.length,
        knownAcceptedOperations: [],
      };
    }

    const seenClientOpIds = new Set<string>();
    for (const entry of [...workingBase, ...workingUndoable, ...workingRedo]) {
      seenClientOpIds.add(entry.clientOperationId);
    }

    return this.applyCommandsAndRebuildState({
      workingBase,
      workingUndoable,
      workingRedo,
      startingSequence: this.canonicalSequence,
      subsequentOperations: deltaOperations,
      seenClientOpIds,
      initialKnownAcceptedOperations: [],
    });
  }

  /**
   * Atomically validates and restores a server-provided snapshot and
   * contiguous subsequent commands onto the canvas and history stacks
   * without emitting synchronization commands.
   *
   * On success, any previously active pointer gesture is cancelled.
   * On failure, both the previous surface (artwork + preview) and any
   * previously active pointer gesture state are restored.
   */
  loadSnapshotState(
    rawSnapshot: unknown,
    rawSubsequentOperations: unknown = [],
  ): RestoredSnapshotState {
    if (this.destroyed) {
      throw new Error(
        'Cannot restore snapshot into a destroyed DrawingEngine.',
      );
    }

    const snapshot = drawingSnapshotSchema.parse(rawSnapshot);
    const subsequentOperations: StoredCommandEntry[] =
      subsequentCommandsArraySchema.parse(rawSubsequentOperations ?? []);

    if (snapshot.undoableOperations.length > this.history.maxEntries) {
      throw new RangeError(
        `Snapshot undoableOperations length (${snapshot.undoableOperations.length}) exceeds engine history limit (${this.history.maxEntries}).`,
      );
    }
    if (snapshot.redoOperations.length > this.history.maxEntries) {
      throw new RangeError(
        `Snapshot redoOperations length (${snapshot.redoOperations.length}) exceeds engine history limit (${this.history.maxEntries}).`,
      );
    }
    if (
      snapshot.baseOperations.length + snapshot.undoableOperations.length >
      MAX_DRAWING_OPERATIONS_REPLAY
    ) {
      throw new RangeError(
        'Snapshot drawable operations exceed maximum replay limit.',
      );
    }

    const seenClientOpIds = new Set<string>();
    const knownAcceptedOperations: KnownAcceptedOperation[] = [];
    const registerSnapshotEntries = (
      entries: ReadonlyArray<StoredDrawableEntry>,
      label: string,
    ): StoredDrawableEntry[] =>
      entries.map((entry) => {
        if (entry.operation.sequence !== entry.sequence) {
          throw new Error(
            `${label} entry sequence (${entry.sequence}) does not match operation sequence (${entry.operation.sequence}).`,
          );
        }
        if (seenClientOpIds.has(entry.clientOperationId)) {
          throw new Error(
            `Duplicate clientOperationId "${entry.clientOperationId}" in snapshot ${label}.`,
          );
        }
        seenClientOpIds.add(entry.clientOperationId);
        knownAcceptedOperations.push({
          clientOperationId: entry.clientOperationId,
          sequence: entry.sequence,
          operation: entry.operation,
        });
        return { ...entry };
      });

    const workingBase = registerSnapshotEntries(
      snapshot.baseOperations,
      'baseOperations',
    );
    const workingUndoable = registerSnapshotEntries(
      snapshot.undoableOperations,
      'undoableOperations',
    );
    const workingRedo = registerSnapshotEntries(
      snapshot.redoOperations,
      'redoOperations',
    );

    return this.applyCommandsAndRebuildState({
      workingBase,
      workingUndoable,
      workingRedo,
      startingSequence: snapshot.lastSequence,
      subsequentOperations,
      seenClientOpIds,
      initialKnownAcceptedOperations: knownAcceptedOperations,
    });
  }

  private applyCommandsAndRebuildState(params: {
    workingBase: StoredDrawableEntry[];
    workingUndoable: StoredDrawableEntry[];
    workingRedo: StoredDrawableEntry[];
    startingSequence: number;
    subsequentOperations: ReadonlyArray<StoredCommandEntry>;
    seenClientOpIds: Set<string>;
    initialKnownAcceptedOperations: KnownAcceptedOperation[];
  }): RestoredSnapshotState {
    const workingBase = params.workingBase;
    const workingUndoable = params.workingUndoable;
    let workingRedo = params.workingRedo;
    const seenClientOpIds = params.seenClientOpIds;
    const knownAcceptedOperations = [...params.initialKnownAcceptedOperations];

    let expectedNextSequence = params.startingSequence + 1;
    for (const entry of params.subsequentOperations) {
      if (entry.sequence < expectedNextSequence) {
        throw new Error(
          `Duplicate or out-of-order subsequent sequence ${entry.sequence}; expected ${expectedNextSequence}.`,
        );
      }
      if (entry.sequence > expectedNextSequence) {
        throw new Error(
          `Subsequent operation sequence gap: expected ${expectedNextSequence}, received ${entry.sequence}.`,
        );
      }
      if (entry.operation.sequence !== entry.sequence) {
        throw new Error(
          `Subsequent entry sequence (${entry.sequence}) does not match operation sequence (${entry.operation.sequence}).`,
        );
      }
      if (seenClientOpIds.has(entry.clientOperationId)) {
        throw new Error(
          `Duplicate clientOperationId "${entry.clientOperationId}" in subsequentOperations.`,
        );
      }
      seenClientOpIds.add(entry.clientOperationId);
      knownAcceptedOperations.push({
        clientOperationId: entry.clientOperationId,
        sequence: entry.sequence,
        operation: entry.operation,
      });

      if (
        entry.operation.type === 'stroke' ||
        entry.operation.type === 'shape' ||
        entry.operation.type === 'clear'
      ) {
        if (
          workingBase.length + workingUndoable.length >=
          MAX_DRAWING_OPERATIONS_REPLAY
        ) {
          throw new RangeError(
            'Restored drawable operations exceed maximum replay limit.',
          );
        }
        workingUndoable.push({
          clientOperationId: entry.clientOperationId,
          sequence: entry.sequence,
          operation: entry.operation,
        });
        workingRedo = [];
        if (workingUndoable.length > this.history.maxEntries) {
          const evicted = workingUndoable.shift();
          if (evicted) {
            workingBase.push(evicted);
          }
        }
      } else if (entry.operation.type === 'undo') {
        const topUndoable = workingUndoable[workingUndoable.length - 1];
        if (
          !topUndoable ||
          topUndoable.clientOperationId !==
            entry.operation.targetClientOperationId
        ) {
          throw new Error(
            `Subsequent undo target "${entry.operation.targetClientOperationId}" does not match top undoable operation.`,
          );
        }
        workingUndoable.pop();
        workingRedo.push(topUndoable);
      } else {
        const topRedo = workingRedo[workingRedo.length - 1];
        if (
          !topRedo ||
          topRedo.clientOperationId !== entry.operation.targetClientOperationId
        ) {
          throw new Error(
            `Subsequent redo target "${entry.operation.targetClientOperationId}" does not match top redoable operation.`,
          );
        }
        workingRedo.pop();
        workingUndoable.push(topRedo);
      }

      expectedNextSequence++;
    }

    const needsHistorySnapshots =
      workingUndoable.length > 0 || workingRedo.length > 0;
    const previousSurfaceSnapshot = this.surface.captureArtworkSnapshot();
    if (needsHistorySnapshots && !previousSurfaceSnapshot) {
      throw new Error(
        'Cannot capture canvas ImageData snapshots for history restoration.',
      );
    }
    const previousPreviewSnapshot = this.surface.capturePreviewSnapshot();
    const savedActiveGesture =
      this.activePointerId !== null
        ? {
            activePointerId: this.activePointerId,
            activeStrokeStyle: this.activeStrokeStyle
              ? { ...this.activeStrokeStyle }
              : null,
            pendingBeforeSnapshot: this.pendingBeforeSnapshot,
            points: this.points.map((point) => ({ ...point })),
            lastLivePoint: this.lastLivePoint
              ? { ...this.lastLivePoint }
              : null,
            lastMidpoint: this.lastMidpoint ? { ...this.lastMidpoint } : null,
            shapeStart: this.shapeStart ? { ...this.shapeStart } : null,
            shapeEnd: this.shapeEnd ? { ...this.shapeEnd } : null,
          }
        : null;

    const undoSnapshots: ImageData[] = [];
    let redoSnapshots: ImageData[] = [];

    try {
      this.cancelStroke();
      this.surface.clearPreview();
      this.surface.clearArtwork();

      for (const entry of workingBase) {
        renderDrawingOperation(this.surface, entry.operation);
      }

      for (const entry of workingUndoable) {
        const beforeSnapshot = this.surface.captureArtworkSnapshot();
        if (!beforeSnapshot) {
          throw new Error(
            'Failed to capture undo ImageData snapshot during restoration.',
          );
        }
        undoSnapshots.push(beforeSnapshot);
        renderDrawingOperation(this.surface, entry.operation);
      }

      if (workingRedo.length > 0) {
        const currentArtwork = this.surface.captureArtworkSnapshot();
        if (!currentArtwork) {
          throw new Error(
            'Failed to capture current artwork ImageData snapshot during restoration.',
          );
        }
        const tempRedo: ImageData[] = [];
        for (let i = workingRedo.length - 1; i >= 0; i--) {
          const redoEntry = workingRedo[i]!;
          renderDrawingOperation(this.surface, redoEntry.operation);
          const afterRedoSnapshot = this.surface.captureArtworkSnapshot();
          if (!afterRedoSnapshot) {
            throw new Error(
              'Failed to capture redo ImageData snapshot during restoration.',
            );
          }
          tempRedo.push(afterRedoSnapshot);
        }
        redoSnapshots = tempRedo.reverse();
        this.surface.restoreArtworkSnapshot(currentArtwork);
      }

      this.surface.render();
      this.history.restoreStacks(undoSnapshots, redoSnapshots);
    } catch (error) {
      if (previousPreviewSnapshot) {
        this.surface.restorePreviewSnapshot(previousPreviewSnapshot);
      } else {
        this.surface.clearPreview();
      }
      if (previousSurfaceSnapshot) {
        this.surface.restoreArtworkSnapshot(previousSurfaceSnapshot);
      }
      if (savedActiveGesture) {
        this.activePointerId = savedActiveGesture.activePointerId;
        this.activeStrokeStyle = savedActiveGesture.activeStrokeStyle;
        this.pendingBeforeSnapshot = savedActiveGesture.pendingBeforeSnapshot;
        this.points = savedActiveGesture.points;
        this.lastLivePoint = savedActiveGesture.lastLivePoint;
        this.lastMidpoint = savedActiveGesture.lastMidpoint;
        this.shapeStart = savedActiveGesture.shapeStart;
        this.shapeEnd = savedActiveGesture.shapeEnd;
      }
      this.surface.render();
      throw error;
    }

    this.committedEntries = [...workingBase, ...workingUndoable];
    this.committedOperations = this.committedEntries.map(
      (entry) => entry.operation,
    );
    this.undoneEntries = [...workingRedo];
    this.undoneOperations = this.undoneEntries.map((entry) => entry.operation);
    this.canonicalSequence = expectedNextSequence - 1;
    this.pendingLocalCommandIds.clear();
    this.nextSequence = expectedNextSequence;
    this.notifyHistoryListeners();

    return {
      lastSequence: expectedNextSequence - 1,
      baseCount: workingBase.length,
      undoableCount: workingUndoable.length,
      redoCount: workingRedo.length,
      knownAcceptedOperations,
    };
  }

  subscribeCommands(
    listener: (command: CommittedDrawingCommand) => void,
  ): () => void {
    this.commandListeners.add(listener);
    return () => {
      this.commandListeners.delete(listener);
    };
  }

  private notifyCommandListeners(command: CommittedDrawingCommand): void {
    for (const listener of this.commandListeners) {
      listener(command);
    }
  }

  subscribeHistory(
    listener: (availability: HistoryAvailability) => void,
  ): () => void {
    this.historyListeners.add(listener);
    return () => {
      this.historyListeners.delete(listener);
    };
  }

  private notifyHistoryListeners(): void {
    const next = this.history.getAvailability();
    if (
      next.canUndo === this.lastNotifiedAvailability.canUndo &&
      next.canRedo === this.lastNotifiedAvailability.canRedo
    ) {
      return;
    }
    this.lastNotifiedAvailability = next;
    for (const listener of this.historyListeners) {
      listener(next);
    }
  }

  private usesPreviewLayer(style: BrushStyle): boolean {
    return (
      isShapeTool(style.tool) || (style.tool === 'brush' && style.opacity < 100)
    );
  }

  private getStrokeTargetContext(
    style: BrushStyle,
  ): { ctx: CanvasRenderingContext2D; alphaOverride?: number } | null {
    if (this.usesPreviewLayer(style)) {
      const previewCtx = this.surface.getPreviewContext();
      return previewCtx ? { ctx: previewCtx, alphaOverride: 1 } : null;
    }
    const artworkCtx = this.surface.getArtworkContext();
    return artworkCtx ? { ctx: artworkCtx } : null;
  }

  private toClampedLogical(
    clientX: number,
    clientY: number,
  ): LogicalPoint | null {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      return null;
    }
    const logical = this.surface.clientToLogical(clientX, clientY);
    if (!logical) {
      return null;
    }
    const { width, height } = this.surface.getLogicalDimensions();
    return clampLogicalPoint(logical, width, height);
  }

  isReadOnly(): boolean {
    return this.readOnly;
  }

  /**
   * Locks or unlocks local drawing mutations. When locking mid-stroke,
   * cancels the active stroke so no partial stroke commits after lock.
   */
  setReadOnly(readOnly: boolean): void {
    this.readOnly = readOnly;
    if (readOnly && this.activePointerId !== null) {
      this.cancelStroke(this.activePointerId);
    }
  }

  /**
   * Begins a new brush, eraser, or shape operation if no other pointer is active.
   */
  beginStroke(pointerId: number, clientX: number, clientY: number): boolean {
    if (this.destroyed || this.readOnly || this.activePointerId !== null) {
      return false;
    }
    const startPoint = this.toClampedLogical(clientX, clientY);
    if (!startPoint) {
      return false;
    }

    const style = { ...this.brushStyle };
    if (this.usesPreviewLayer(style)) {
      this.surface.clearPreview();
      this.surface.setPreviewAlpha(style.opacity / 100);
    }

    const target = this.getStrokeTargetContext(style);
    if (!target) {
      return false;
    }

    this.pendingBeforeSnapshot = this.surface.captureArtworkSnapshot();
    this.activePointerId = pointerId;
    this.activeStrokeStyle = style;

    if (isShapeTool(style.tool)) {
      this.shapeStart = startPoint;
      this.shapeEnd = startPoint;
      this.points = [startPoint];
      this.lastMidpoint = null;
      drawShape(
        target.ctx,
        style.tool,
        startPoint,
        startPoint,
        style,
        target.alphaOverride,
      );
      this.surface.render();
      return true;
    }

    this.shapeStart = null;
    this.shapeEnd = null;
    this.points = [startPoint];
    this.lastLivePoint = startPoint;
    this.lastMidpoint = startPoint;

    drawBrushDot(target.ctx, startPoint, style, target.alphaOverride);
    this.surface.render();
    return true;
  }

  /**
   * Extends the active stroke or replaces the active shape preview.
   */
  extendStroke(
    pointerId: number,
    samples: ReadonlyArray<PointerSample>,
  ): boolean {
    if (
      this.destroyed ||
      this.activePointerId !== pointerId ||
      !this.activeStrokeStyle ||
      samples.length === 0
    ) {
      return false;
    }

    const style = this.activeStrokeStyle;
    const target = this.getStrokeTargetContext(style);
    if (!target) {
      return false;
    }

    if (isShapeTool(style.tool)) {
      let nextEnd: LogicalPoint | null = null;
      for (const sample of samples) {
        const mapped = this.toClampedLogical(sample.clientX, sample.clientY);
        if (mapped) {
          nextEnd = mapped;
        }
      }
      if (!nextEnd || !this.shapeStart) {
        return false;
      }
      if (
        this.shapeEnd &&
        this.shapeEnd.x === nextEnd.x &&
        this.shapeEnd.y === nextEnd.y
      ) {
        return false;
      }
      this.shapeEnd = nextEnd;
      this.points = [this.shapeStart, nextEnd];
      this.surface.clearPreview();
      this.surface.setPreviewAlpha(style.opacity / 100);
      drawShape(
        target.ctx,
        style.tool,
        this.shapeStart,
        nextEnd,
        style,
        target.alphaOverride,
      );
      this.surface.render();
      return true;
    }

    let drewAny = false;
    for (const sample of samples) {
      const nextPoint = this.toClampedLogical(sample.clientX, sample.clientY);
      if (!nextPoint) {
        continue;
      }

      const prevPoint = this.lastLivePoint;
      if (!prevPoint) {
        this.points.push(nextPoint);
        this.lastLivePoint = nextPoint;
        this.lastMidpoint = nextPoint;
        continue;
      }

      if (prevPoint.x === nextPoint.x && prevPoint.y === nextPoint.y) {
        continue;
      }

      const mid: LogicalPoint = {
        x: (prevPoint.x + nextPoint.x) / 2,
        y: (prevPoint.y + nextPoint.y) / 2,
      };
      const curveStart = this.lastMidpoint ?? prevPoint;
      drawBrushCurve(
        target.ctx,
        curveStart,
        prevPoint,
        mid,
        style,
        target.alphaOverride,
      );

      this.lastMidpoint = mid;
      this.lastLivePoint = nextPoint;
      this.points.push(nextPoint);
      if (this.points.length >= MAX_DRAWING_OPERATION_POINTS * 2) {
        this.points = resampleStrokePoints(
          this.points,
          MAX_DRAWING_OPERATION_POINTS,
        );
      }
      drewAny = true;
    }

    if (drewAny) {
      this.surface.render();
    }
    return drewAny;
  }

  /**
   * Completes the active stroke or commits the active shape preview once,
   * recording the pre-action snapshot in history.
   */
  endStroke(pointerId: number): boolean {
    if (
      this.destroyed ||
      this.activePointerId !== pointerId ||
      !this.activeStrokeStyle
    ) {
      return false;
    }

    const style = this.activeStrokeStyle;
    const target = this.getStrokeTargetContext(style);
    const lastPoint = this.lastLivePoint;
    let needsRender = false;

    if (
      !isShapeTool(style.tool) &&
      target &&
      this.points.length >= 2 &&
      lastPoint &&
      this.lastMidpoint &&
      (this.lastMidpoint.x !== lastPoint.x ||
        this.lastMidpoint.y !== lastPoint.y)
    ) {
      drawBrushSegment(
        target.ctx,
        this.lastMidpoint,
        lastPoint,
        style,
        target.alphaOverride,
      );
      needsRender = true;
    }

    if (this.usesPreviewLayer(style)) {
      this.surface.commitPreview(style.opacity / 100);
      needsRender = true;
    }

    if (needsRender) {
      this.surface.render();
    }

    if (this.pendingBeforeSnapshot !== null) {
      this.history.push(this.pendingBeforeSnapshot);
      this.pendingBeforeSnapshot = null;
      this.notifyHistoryListeners();
    }

    const { width, height } = this.surface.getLogicalDimensions();
    if (isShapeTool(style.tool) && this.shapeStart && this.shapeEnd) {
      const op: DrawingOperation = {
        type: 'shape',
        sequence: this.nextSequence++,
        tool: style.tool,
        color: style.color,
        size: style.size,
        opacity: style.opacity,
        shapeMode: style.shapeMode,
        shapeThickness: style.shapeThickness,
        start: logicalToNormalized(this.shapeStart, width, height),
        end: logicalToNormalized(this.shapeEnd, width, height),
      };
      const clientOperationId = generateClientOperationId();
      this.committedOperations.push(op);
      this.committedEntries.push({
        clientOperationId,
        sequence: op.sequence,
        operation: op,
      });
      this.undoneOperations = [];
      this.undoneEntries = [];
      this.pendingLocalCommandIds.add(clientOperationId);
      this.notifyCommandListeners({ clientOperationId, operation: op });
    } else if (
      (style.tool === 'brush' || style.tool === 'eraser') &&
      this.points.length > 0
    ) {
      const boundedPoints = resampleStrokePoints(
        this.points,
        MAX_DRAWING_OPERATION_POINTS,
      );
      const op: DrawingOperation = {
        type: 'stroke',
        sequence: this.nextSequence++,
        tool: style.tool,
        color: style.color,
        size: style.size,
        opacity: style.opacity,
        points: boundedPoints.map((p) => logicalToNormalized(p, width, height)),
      };
      const clientOperationId = generateClientOperationId();
      this.committedOperations.push(op);
      this.committedEntries.push({
        clientOperationId,
        sequence: op.sequence,
        operation: op,
      });
      this.undoneOperations = [];
      this.undoneEntries = [];
      this.pendingLocalCommandIds.add(clientOperationId);
      this.notifyCommandListeners({ clientOperationId, operation: op });
    }

    this.activePointerId = null;
    this.activeStrokeStyle = null;
    this.points = [];
    this.lastLivePoint = null;
    this.lastMidpoint = null;
    this.shapeStart = null;
    this.shapeEnd = null;
    return true;
  }

  /**
   * Safely terminates an active stroke or discards an active shape preview
   * without recording a history entry or leaving partial artwork.
   */
  cancelStroke(pointerId?: number): boolean {
    if (this.activePointerId === null) {
      return false;
    }
    if (pointerId !== undefined && this.activePointerId !== pointerId) {
      return false;
    }
    if (
      this.activeStrokeStyle &&
      this.usesPreviewLayer(this.activeStrokeStyle)
    ) {
      this.surface.clearPreview();
      this.surface.render();
    } else if (this.pendingBeforeSnapshot !== null) {
      this.surface.restoreArtworkSnapshot(this.pendingBeforeSnapshot);
      this.surface.render();
    }
    this.pendingBeforeSnapshot = null;
    this.activePointerId = null;
    this.activeStrokeStyle = null;
    this.points = [];
    this.lastLivePoint = null;
    this.lastMidpoint = null;
    this.shapeStart = null;
    this.shapeEnd = null;
    return true;
  }

  /**
   * Restores the previous committed artwork state.
   */
  undo(): boolean {
    if (
      this.destroyed ||
      this.readOnly ||
      this.isStrokeActive() ||
      !this.history.canUndo()
    ) {
      return false;
    }
    const current = this.surface.captureArtworkSnapshot();
    if (!current) {
      return false;
    }
    const previous = this.history.undo(current);
    if (!previous) {
      return false;
    }
    this.surface.restoreArtworkSnapshot(previous);
    this.surface.render();
    const undoneOp = this.committedOperations.pop();
    if (undoneOp) {
      this.undoneOperations.push(undoneOp);
    }
    const undoneEntry = this.committedEntries.pop();
    if (undoneEntry) {
      const undoOpId = generateClientOperationId();
      this.undoneEntries.push(undoneEntry);
      this.pendingLocalCommandIds.add(undoOpId);
      this.notifyCommandListeners({
        clientOperationId: undoOpId,
        operation: {
          type: 'undo',
          sequence: 0,
          targetClientOperationId: undoneEntry.clientOperationId,
        },
      });
    }
    this.notifyHistoryListeners();
    return true;
  }

  /**
   * Restores the next undone artwork state.
   */
  redo(): boolean {
    if (
      this.destroyed ||
      this.readOnly ||
      this.isStrokeActive() ||
      !this.history.canRedo()
    ) {
      return false;
    }
    const current = this.surface.captureArtworkSnapshot();
    if (!current) {
      return false;
    }
    const next = this.history.redo(current);
    if (!next) {
      return false;
    }
    this.surface.restoreArtworkSnapshot(next);
    this.surface.render();
    const redoneOp = this.undoneOperations.pop();
    if (redoneOp) {
      this.committedOperations.push(redoneOp);
    }
    const redoneEntry = this.undoneEntries.pop();
    if (redoneEntry) {
      const redoOpId = generateClientOperationId();
      this.committedEntries.push(redoneEntry);
      this.pendingLocalCommandIds.add(redoOpId);
      this.notifyCommandListeners({
        clientOperationId: redoOpId,
        operation: {
          type: 'redo',
          sequence: 0,
          targetClientOperationId: redoneEntry.clientOperationId,
        },
      });
    }
    this.notifyHistoryListeners();
    return true;
  }

  /**
   * Clears all committed artwork as an undoable history action.
   */
  clear(): boolean {
    if (this.destroyed || this.readOnly || this.isStrokeActive()) {
      return false;
    }
    const before = this.surface.captureArtworkSnapshot();
    if (!before) {
      return false;
    }
    this.history.push(before);
    const op: DrawingOperation = {
      type: 'clear',
      sequence: this.nextSequence++,
    };
    const clientOperationId = generateClientOperationId();
    this.committedOperations.push(op);
    this.committedEntries.push({
      clientOperationId,
      sequence: op.sequence,
      operation: op,
    });
    this.undoneOperations = [];
    this.undoneEntries = [];
    this.surface.clearPreview();
    this.surface.clearArtwork();
    this.surface.render();
    this.pendingLocalCommandIds.add(clientOperationId);
    this.notifyHistoryListeners();
    this.notifyCommandListeners({ clientOperationId, operation: op });
    return true;
  }

  destroy(): void {
    this.cancelStroke();
    this.history.clearAll();
    this.committedOperations = [];
    this.undoneOperations = [];
    this.committedEntries = [];
    this.undoneEntries = [];
    this.historyListeners.clear();
    this.viewportListeners.clear();
    this.gridListeners.clear();
    this.commandListeners.clear();
    this.destroyed = true;
    this.surface.destroy();
  }
}
