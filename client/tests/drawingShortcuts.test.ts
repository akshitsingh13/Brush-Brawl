import { MAX_BRUSH_SIZE, MIN_BRUSH_SIZE } from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  BRUSH_SIZE_SHORTCUT_STEP,
  handleDrawingShortcutKeyDown,
  isEditableShortcutTarget,
  type ShortcutKeyEventLike,
} from '../src/features/drawing/index';

function createKeyEvent(
  key: string,
  overrides: Partial<ShortcutKeyEventLike> = {},
): ShortcutKeyEventLike & { preventDefault: ReturnType<typeof vi.fn> } {
  const preventDefault = vi.fn();
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: null,
    ...overrides,
    preventDefault,
  };
}

describe('M2.9 drawing keyboard shortcuts', () => {
  it('handles Ctrl+Z / Cmd+Z undo and Ctrl+Y / Cmd+Y redo', () => {
    const onUndo = vi.fn(() => true);
    const onRedo = vi.fn(() => true);
    const onStyleChange = vi.fn();

    const ctrlZ = createKeyEvent('z', { ctrlKey: true });
    expect(
      handleDrawingShortcutKeyDown(ctrlZ, {
        brushSize: 6,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(ctrlZ.preventDefault).toHaveBeenCalledTimes(1);

    const cmdZ = createKeyEvent('Z', { metaKey: true });
    expect(
      handleDrawingShortcutKeyDown(cmdZ, {
        brushSize: 6,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(2);

    const ctrlY = createKeyEvent('y', { ctrlKey: true });
    expect(
      handleDrawingShortcutKeyDown(ctrlY, {
        brushSize: 6,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(true);
    expect(onRedo).toHaveBeenCalledTimes(1);
    expect(ctrlY.preventDefault).toHaveBeenCalledTimes(1);

    const cmdY = createKeyEvent('Y', { metaKey: true });
    expect(
      handleDrawingShortcutKeyDown(cmdY, {
        brushSize: 6,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(true);
    expect(onRedo).toHaveBeenCalledTimes(2);
  });

  it('switches tools with E and B and adjusts brush size with [ and ] within documented limits', () => {
    const onUndo = vi.fn(() => true);
    const onRedo = vi.fn(() => true);
    const onStyleChange = vi.fn();

    const eKey = createKeyEvent('e');
    expect(
      handleDrawingShortcutKeyDown(eKey, {
        brushSize: 10,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(true);
    expect(onStyleChange).toHaveBeenLastCalledWith({ tool: 'eraser' });

    const bKey = createKeyEvent('B');
    expect(
      handleDrawingShortcutKeyDown(bKey, {
        brushSize: 10,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(true);
    expect(onStyleChange).toHaveBeenLastCalledWith({ tool: 'brush' });

    const decKey = createKeyEvent('[');
    expect(
      handleDrawingShortcutKeyDown(decKey, {
        brushSize: 10,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(true);
    expect(onStyleChange).toHaveBeenLastCalledWith({
      size: 10 - BRUSH_SIZE_SHORTCUT_STEP,
    });

    const incKey = createKeyEvent(']');
    expect(
      handleDrawingShortcutKeyDown(incKey, {
        brushSize: 10,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(true);
    expect(onStyleChange).toHaveBeenLastCalledWith({
      size: 10 + BRUSH_SIZE_SHORTCUT_STEP,
    });

    // Clamping at MIN_BRUSH_SIZE and MAX_BRUSH_SIZE
    handleDrawingShortcutKeyDown(createKeyEvent('['), {
      brushSize: MIN_BRUSH_SIZE,
      onStyleChange,
      onUndo,
      onRedo,
    });
    expect(onStyleChange).toHaveBeenLastCalledWith({ size: MIN_BRUSH_SIZE });

    handleDrawingShortcutKeyDown(createKeyEvent(']'), {
      brushSize: MAX_BRUSH_SIZE,
      onStyleChange,
      onUndo,
      onRedo,
    });
    expect(onStyleChange).toHaveBeenLastCalledWith({ size: MAX_BRUSH_SIZE });
  });

  it('ignores shortcuts when input, textarea, select, or contenteditable is focused', () => {
    const onUndo = vi.fn(() => true);
    const onRedo = vi.fn(() => true);
    const onStyleChange = vi.fn();

    const targets = [
      { tagName: 'INPUT' },
      { tagName: 'TEXTAREA' },
      { tagName: 'SELECT' },
      { tagName: 'DIV', isContentEditable: true },
      {
        tagName: 'DIV',
        getAttribute: (name: string) =>
          name === 'contenteditable' ? 'true' : null,
      },
    ];

    for (const target of targets) {
      expect(isEditableShortcutTarget(target as unknown as EventTarget)).toBe(
        true,
      );
      const evt = createKeyEvent('e', {
        target: target as unknown as EventTarget,
      });
      expect(
        handleDrawingShortcutKeyDown(evt, {
          brushSize: 10,
          onStyleChange,
          onUndo,
          onRedo,
        }),
      ).toBe(false);
      expect(evt.preventDefault).not.toHaveBeenCalled();
    }

    expect(onStyleChange).not.toHaveBeenCalled();
    expect(onUndo).not.toHaveBeenCalled();
    expect(onRedo).not.toHaveBeenCalled();
  });

  it('ignores repeat events and unwanted modifier combinations', () => {
    const onUndo = vi.fn(() => true);
    const onRedo = vi.fn(() => true);
    const onStyleChange = vi.fn();

    expect(
      handleDrawingShortcutKeyDown(createKeyEvent('e', { repeat: true }), {
        brushSize: 10,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(false);

    expect(
      handleDrawingShortcutKeyDown(createKeyEvent(']', { repeat: true }), {
        brushSize: 10,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(false);

    expect(
      handleDrawingShortcutKeyDown(createKeyEvent('e', { altKey: true }), {
        brushSize: 10,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(false);

    expect(
      handleDrawingShortcutKeyDown(createKeyEvent('b', { ctrlKey: true }), {
        brushSize: 10,
        onStyleChange,
        onUndo,
        onRedo,
      }),
    ).toBe(false);

    expect(
      handleDrawingShortcutKeyDown(
        createKeyEvent('z', { ctrlKey: true, shiftKey: true }),
        {
          brushSize: 10,
          onStyleChange,
          onUndo,
          onRedo,
        },
      ),
    ).toBe(false);

    expect(onStyleChange).not.toHaveBeenCalled();
    expect(onUndo).not.toHaveBeenCalled();
    expect(onRedo).not.toHaveBeenCalled();
  });
});
