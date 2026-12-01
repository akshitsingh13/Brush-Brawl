---
name: canvas-engine
description: Build and maintain Draw Battle's 2D drawing engine, tools, input handling, history, viewport transforms, export and drawing-data synchronization. Use whenever changing the drawing canvas or drawing operations.
---

# Canvas Engine Skill

## Purpose

Implement a reliable, responsive 2D drawing surface for Draw Battle. The canvas is a core gameplay feature: it must feel immediate, preserve artwork and produce consistent drawing data for the opponent reveal and AI evaluation.

## Read before working

- `AGENTS.md`
- `DESIGN.md`
- `GAME_RULES.md`
- `ARCHITECTURE.md`
- `IMPLEMENTATION_PLAN.md`

Treat `GAME_RULES.md` as the authority for player-facing drawing behaviour and `ARCHITECTURE.md` as the authority for technical boundaries.

## Responsibilities

- Canvas setup, rendering and resizing
- Pointer and touch input
- Brush, eraser, colour and size controls
- Line, rectangle and ellipse tools
- Undo, redo and clear
- Zoom and pan
- Grid overlay behaviour
- Drawing operation representation and replay
- PNG export and submission image generation
- Local drawing preservation and synchronization integration

## Implementation principles

### 1. Separate the engine from React

- Keep core drawing logic in focused modules independent of page components.
- React components should own presentation and connect user input to engine APIs.
- Avoid storing every pointer-move event in React component state.
- Use refs or an engine/controller abstraction for high-frequency mutable drawing state.
- Expose clear operations such as begin stroke, append point, end stroke, undo, redo, clear, resize, render and export.

### 2. Coordinate system

- Store drawing geometry in normalized coordinates from `0` to `1` relative to the logical canvas.
- Convert pointer coordinates into logical canvas coordinates, accounting for CSS size, device pixel ratio, zoom and pan.
- Do not persist raw screen pixels as the canonical geometry.
- Ensure the same operation can be replayed at different display sizes.
- Clamp or reject invalid coordinates and malformed values.

### 3. Rendering and input

- Prefer Pointer Events for unified mouse, pen and touch input.
- Handle pointer capture and cancellation safely.
- Keep local drawing responsive; network activity must never block pointer rendering.
- Account for `devicePixelRatio` when sizing the backing canvas.
- Resizing the visible canvas must not erase the logical drawing.
- Avoid unnecessary full-canvas redraws during every React render.
- If using an offscreen or layered canvas, document the purpose of each layer.

### 4. Tools and history

- Implement only the tools specified in `GAME_RULES.md`.
- Store the drawing style with each stroke/operation so later brush-setting changes do not alter previous work.
- Undo and redo must restore the exact previous drawing state, including relevant style and shape properties.
- Clear must be undoable and follow the confirmation behaviour in the game rules.
- Set a sensible history limit and avoid unbounded memory growth.
- Ensure eraser behaviour is deterministic when operations are replayed.

### 5. Viewport and overlays

- Keep zoom/pan transforms separate from canonical drawing coordinates.
- Ensure pointer input maps correctly while zoomed or panned.
- Support the defined one-finger draw and two-finger viewport gestures on touch devices.
- Grid overlays are presentation-only and must not be included in exported artwork or AI evaluation.
- Do not allow UI overlays to intercept drawing input unintentionally.

### 6. Export and submission

- Export the artwork at the agreed logical resolution and with the intended background.
- Exclude grid overlays, selection guides and editor-only UI.
- Make export deterministic from the canonical drawing data.
- Keep the local drawing if upload or synchronization fails.
- Do not silently replace the latest local drawing with an older server snapshot.

### 7. Multiplayer integration

- Use normalized drawing operations and sequence numbers as defined in `ARCHITECTURE.md`.
- Batch operations where appropriate; do not emit a network event for every raw pointer sample without considering payload and event rate.
- Treat server acknowledgements and snapshots as synchronization information, not as permission to block local drawing.
- Handle duplicate, delayed and missing operations safely.
- Follow the autosync, retry and submission-flush behaviour in `GAME_RULES.md`.
- Never expose a player's in-progress drawing to the opponent before reveal.

## Common mistakes to avoid

- Keeping the entire drawing only in React state.
- Using CSS pixel coordinates as persisted drawing geometry.
- Losing artwork when the browser resizes or rotates.
- Exporting the grid overlay as part of the drawing.
- Letting zoom/pan change the underlying artwork.
- Breaking undo/redo when brush settings change.
- Allowing network latency to interrupt drawing.
- Trusting unvalidated drawing operations from another client.
- Replacing unsynchronized local artwork with stale remote data.

## Testing checklist

- [ ] Each required tool works with mouse input.
- [ ] Touch drawing works on supported mobile layouts.
- [ ] Two-finger zoom/pan does not create accidental strokes.
- [ ] Brush size, colour and opacity behave as specified.
- [ ] Undo and redo restore exact prior states.
- [ ] Clear is reversible according to the game rules.
- [ ] Resize and device rotation preserve the drawing.
- [ ] Normalized operations replay consistently at different sizes.
- [ ] Grid and editor overlays are excluded from export.
- [ ] Exported image matches the visible submitted artwork.
- [ ] Large/invalid operations are rejected or safely bounded.
- [ ] Local artwork survives a simulated network failure.
- [ ] Synchronization does not reveal private drawings early.

## Completion criteria

A canvas task is complete only when its behaviour matches the game rules, local input remains responsive, drawing data is replayable and exportable, relevant tests pass, and failure cases do not destroy the player's artwork.
