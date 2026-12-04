import { useEffect, useRef } from 'react';
import { clampBrushSize, type BrushStyle } from '../tools/brush';

export const BRUSH_SIZE_SHORTCUT_STEP = 2;

export interface DrawingShortcutOptions {
  enabled?: boolean;
  brushSize: number;
  onStyleChange: (partial: Partial<BrushStyle>) => void;
  onUndo: () => boolean;
  onRedo: () => boolean;
}

export interface ShortcutKeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  target: EventTarget | null;
  preventDefault: () => void;
}

/**
 * Returns true if the event target (or active element) is a text-input or
 * editable control whose normal browser typing/editing must not be hijacked.
 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  const candidates: Array<EventTarget | null> = [target];
  if (typeof document !== 'undefined' && document.activeElement) {
    candidates.push(document.activeElement);
  }

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    const el = candidate as {
      tagName?: string;
      isContentEditable?: boolean;
      getAttribute?: (name: string) => string | null;
    };
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    if (el.isContentEditable === true) {
      return true;
    }
    const contentEditableAttr = el.getAttribute?.('contenteditable');
    if (
      contentEditableAttr === '' ||
      contentEditableAttr === 'true' ||
      contentEditableAttr === 'plaintext-only'
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Pure keyboard shortcut dispatcher for Draw Battle's drawing workspace.
 * Returns true if a drawing shortcut was matched and handled.
 */
export function handleDrawingShortcutKeyDown(
  event: ShortcutKeyEventLike,
  options: Omit<DrawingShortcutOptions, 'enabled'>,
): boolean {
  if (isEditableShortcutTarget(event.target)) {
    return false;
  }

  const keyLower = event.key.toLowerCase();
  const hasPrimaryModifier = event.ctrlKey || event.metaKey;

  if (
    hasPrimaryModifier &&
    !event.altKey &&
    !event.shiftKey &&
    keyLower === 'z'
  ) {
    event.preventDefault();
    options.onUndo();
    return true;
  }

  if (
    hasPrimaryModifier &&
    !event.altKey &&
    !event.shiftKey &&
    keyLower === 'y'
  ) {
    event.preventDefault();
    options.onRedo();
    return true;
  }

  // Single-key tool & brush-size shortcuts must ignore modifier keys and key repeat.
  if (hasPrimaryModifier || event.altKey || event.repeat) {
    return false;
  }

  if (keyLower === 'e' && !event.shiftKey) {
    event.preventDefault();
    options.onStyleChange({ tool: 'eraser' });
    return true;
  }

  if (keyLower === 'b' && !event.shiftKey) {
    event.preventDefault();
    options.onStyleChange({ tool: 'brush' });
    return true;
  }

  if (event.key === '[') {
    event.preventDefault();
    options.onStyleChange({
      size: clampBrushSize(
        options.brushSize - BRUSH_SIZE_SHORTCUT_STEP,
        options.brushSize,
      ),
    });
    return true;
  }

  if (event.key === ']') {
    event.preventDefault();
    options.onStyleChange({
      size: clampBrushSize(
        options.brushSize + BRUSH_SIZE_SHORTCUT_STEP,
        options.brushSize,
      ),
    });
    return true;
  }

  return false;
}

/**
 * Registers Draw Battle drawing keyboard shortcuts while the workspace is mounted,
 * cleaning up the listener on unmount without hijacking text-input behaviour.
 */
export function useDrawingShortcuts({
  enabled = true,
  brushSize,
  onStyleChange,
  onUndo,
  onRedo,
}: DrawingShortcutOptions): void {
  const latestRef = useRef({
    brushSize,
    onStyleChange,
    onUndo,
    onRedo,
  });
  latestRef.current = {
    brushSize,
    onStyleChange,
    onUndo,
    onRedo,
  };

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      handleDrawingShortcutKeyDown(event, latestRef.current);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [enabled]);
}
