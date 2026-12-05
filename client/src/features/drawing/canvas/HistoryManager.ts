import { DEFAULT_HISTORY_LIMIT } from '@draw-battle/shared';

export interface HistoryAvailability {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

/**
 * Framework-independent bounded undo/redo stack manager.
 *
 * Stores snapshots of previous committed states up to maxEntries.
 * Evicts the oldest undo entry when capacity is exceeded without
 * altering the current state.
 */
export class HistoryManager<T> {
  readonly maxEntries: number;
  private undoStack: T[] = [];
  private redoStack: T[] = [];

  constructor(maxEntries = DEFAULT_HISTORY_LIMIT) {
    this.maxEntries =
      Number.isFinite(maxEntries) && maxEntries >= 1
        ? Math.floor(maxEntries)
        : DEFAULT_HISTORY_LIMIT;
  }

  /**
   * Records a pre-action snapshot after a drawing action commits
   * and clears any invalidated redo branch.
   */
  push(beforeSnapshot: T): void {
    this.undoStack.push(beforeSnapshot);
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
    if (this.redoStack.length > 0) {
      this.redoStack = [];
    }
  }

  /**
   * Pops the most recent undo snapshot and pushes currentSnapshot onto redoStack.
   */
  undo(currentSnapshot: T): T | null {
    const previous = this.undoStack.pop();
    if (previous === undefined) {
      return null;
    }
    this.redoStack.push(currentSnapshot);
    return previous;
  }

  /**
   * Pops the most recent redo snapshot and pushes currentSnapshot onto undoStack.
   */
  redo(currentSnapshot: T): T | null {
    const next = this.redoStack.pop();
    if (next === undefined) {
      return null;
    }
    this.undoStack.push(currentSnapshot);
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
    return next;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getUndoCount(): number {
    return this.undoStack.length;
  }

  getRedoCount(): number {
    return this.redoStack.length;
  }

  getAvailability(): HistoryAvailability {
    return {
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
    };
  }

  clearAll(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  /**
   * Atomically replaces both undo and redo stacks from externally
   * reconstructed snapshots without truncating or sharing caller arrays.
   *
   * - `undoStack` is ordered chronologically (index 0 oldest, last next to undo).
   * - `redoStack` is ordered in stack-pop order (last next to redo).
   */
  restoreStacks(
    undoStack: ReadonlyArray<T>,
    redoStack: ReadonlyArray<T>,
  ): void {
    const validatedUndo = this.validateStack(undoStack, 'undoStack');
    const validatedRedo = this.validateStack(redoStack, 'redoStack');

    this.undoStack = validatedUndo;
    this.redoStack = validatedRedo;
  }

  private validateStack(stack: ReadonlyArray<T>, label: string): T[] {
    if (!Array.isArray(stack)) {
      throw new TypeError(`${label} must be an array.`);
    }
    if (stack.length > this.maxEntries) {
      throw new RangeError(
        `${label} length (${stack.length}) exceeds history limit (${this.maxEntries}).`,
      );
    }

    const copy: T[] = [];
    for (let i = 0; i < stack.length; i++) {
      const entry = stack[i];
      if (entry === undefined || entry === null) {
        throw new TypeError(`${label} contains nullish entry at index ${i}.`);
      }
      copy.push(entry);
    }
    return copy;
  }
}
