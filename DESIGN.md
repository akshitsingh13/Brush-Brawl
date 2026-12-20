# DESIGN.md — Draw Battle

This document defines the visual and interaction direction for Draw Battle V1, aligned with **Google Stitch Concept B — Creative Studio** (`assests/stitch_draw_battle_visual_identity/` and `docs/STITCH_DESIGN_INTEGRATION.md`).

## 1. Design direction

**Core direction:** Creative Studio — Warm Paper & Studio Pigments.

Draw Battle should feel like a sunlit sketchbook studio: warm archival paper surfaces, crisp charcoal-ink outlines, hard-offset paper shadows, bold primary pigments (Cobalt Blue, Tomato Red, Butter Yellow), and custom illustrated mascot characters. It must never look like a generic SaaS dashboard, a glowing dark-mode AI template, or a children's learning app.

### Brand personality

- Playful, tactile, and hand-crafted
- Expressive without visual clutter
- Competitive, but welcoming and friendly
- Clear, readable, and canvas-first

### Visual principles

1. **Warm paper & studio pigments:** Use archival `#FAF6EE` / `#F5F0E6` paper surfaces with `#1C1C17` ink outlines and restrained Cobalt (`#1D4ED8`), Tomato (`#E63946`), and Butter (`#FACC15`) accents.
2. **Hard-offset depth, never blur/glow:** Use solid `#1C1C17` offset shadows (`.paper-shadow`, `.paper-shadow-sm`) instead of soft drop shadows, glassmorphism, or neon gradients.
3. **Canvas-first:** Keep the drawing `<canvas>` pure `#FFFFFF` (`--studio-canvas-paper`) and unobstructed in both Light and Dark themes.
4. **Readable at a glance:** Use tabular monospace typography for room codes, timers, and scores so changing numbers never shift layout.
5. **Consistent interaction:** Reuse the Concept B primitives (`StudioShell`, `PaperCard`, `StudioButton`, `StickerBadge`, `MascotAvatar`, `StudioModal`) rather than inventing one-off styles.

## 2. Colour system (Concept B — Creative Studio)

### Light Theme (`:root`, `:root[data-theme='light']`)

| Token | Value | Intended use |
| --- | --- | --- |
| Primary / Cobalt | `#1D4ED8` | Primary CTAs (`Play Now`, `Submit Drawing`), Host badge, room code emphasis |
| Primary Container | `#DCE1FF` | Active player pill, feature chips (`on-primary-container`: `#001551`) |
| Secondary / Tomato | `#E63946` | Opponent highlight, secondary urgency (`on-secondary`: `#111111`) |
| Secondary Container | `#FFDAD8` | Timer pill, delete hover, badge chips (`on-secondary-container`: `#410007`) |
| Tertiary / Butter | `#FACC15` | `Try Demo`, `Ready` badge, `Draw: <word>` prompt pill (`on-tertiary`: `#231B00`) |
| Tertiary Container | `#FFF0CA` | Callout pills, hover highlights (`on-tertiary-container`: `#3C2F00`) |
| Surface Page (Warm Paper) | `#FAF6EE` | Global sketchbook grid background |
| Surface Low | `#F5F0E6` | Elevated card & rail surfaces |
| Surface | `#ECE5D5` | Secondary containers, round pills, slider tracks |
| Surface High | `#E2D9C5` | Higher-emphasis warm paper surface |
| Ink / Outline | `#1C1C17` | Primary text and standard `2px` ink borders |
| Muted Text | `#605E58` | Secondary/helper copy |
| Outline Variant | `#C9C6BF` | Subtle internal dividers |
| Canvas Paper | `#FFFFFF` | Active drawing `<canvas>` & high-focus arena cards |
| Success | `#15803D` | Connected indicators, positive status |
| Error | `#BA1A1A` | Validation errors, destructive actions |

### Dark Theme (`:root[data-theme='dark']`)

- Deep charcoal page `#141411`, layered dark surfaces (`#1D1C18`, `#26241F`, `#312E27`), warm archival text `#F5F0E6`, muted `#B7B2A6`, borders `#6B6557`, hard shadows `#090907`, and recognizable studio pigments (`#3B82F6` Cobalt, `#EF4444` Tomato, `#FACC15` Butter).
- `--studio-canvas-paper` remains `#FFFFFF` so drawing colors stay accurate.

### Colour rules

- Reference CSS custom properties (`--studio-*`) rather than scattering raw hex values in components.
- Never rely on colour alone to communicate player state, ready status, or errors.

## 3. Typography

| Role | Font Family | Scale / Usage |
| --- | --- | --- |
| Display / Headline | `Boogaloo` | `display-lg` (`56px/60px`), `display-lg-mobile` (`32px/36px`), `headline-lg` (`34px/38px`), `headline-md` (`20px/28px`) |
| Title / Body / Label | `Capriola` | `title-md` (`16px/22px`), `body-md` (`14px/20px`), `label-sm` (`12px/16px`) |
| Timers, Codes & Scores | `Sometype Mono` | `mono-lg` (`28px/32px`, `700`), `mono-md` (`14px/20px`, `700`, `tabular-nums`) |

Loaded via Google Fonts (`display=swap`) with system font fallbacks. Respect `:root[data-text-size='small' | 'default' | 'large']` (`14px` / `16px` / `18px`).

## 4. Shape, spacing and depth

- **Radii:** `sm: 6px`, `default: 10px`, `md: 12px`, `lg: 16px`, `xl: 24px`, `full: 9999px` (reserved for hero CTAs, badges, and circular mascot avatars — avoid making every control a pill).
- **Spacing:** `4px` (`xs`), `8px` (`sm`), `16px` (`md`), `24px` (`lg`), `32px` (`xl`), `48px` (`section`).
- **Borders & Depth:** `2px solid var(--studio-outline)` (`4px` on lobby mascot avatars), `.paper-shadow` (`4px 4px 0px`), `.paper-shadow-lg` (`5px 5px 0px`), `.paper-shadow-sm` (`2px 2px 0px`), and `.sketch-grid` (`24px × 24px` subtle cobalt grid).
- **Anti-slop rule:** No gradients, no neon glows, no glassmorphism, no decorative floating blobs.

## 5. Components and interaction states

Create reusable components for repeated patterns. Components should support clear variants and states rather than one-off styling.

At minimum, define consistent styles for:
- Primary, secondary, tertiary and destructive buttons
- Icon buttons and tool buttons
- Text inputs and validation messages
- Cards and panels
- Badges and status indicators
- Dialogs, confirmation prompts and toasts
- Tabs, segmented controls and toggles
- Player identity and avatar
- Score display and round indicator
- Timer
- Loading, empty, error and connection states

Every interactive component must have:
- Default state
- Hover state where hover exists
- Focus-visible state
- Pressed/active state
- Disabled state
- Loading state where relevant

Do not communicate an action only through an icon if its meaning may be unclear. Provide a label, tooltip or accessible name.

## 6. Screen-level design direction

### Landing page

- Communicate the game concept immediately: draw the same word, reveal together, compare scores.
- Use a memorable hero illustration or playful composition, not a generic gradient hero.
- Make Create Room the clearest primary action.
- Explain the private 1v1 flow in a small number of steps.
- Include a clear How to Play entry point and a visible Demo entry point if demo mode is available.
- Keep the page focused; avoid unnecessary marketing sections.

### Guest setup and room creation

- Keep guest entry short and frictionless.
- Make username and avatar selection easy to understand.
- V1 preset avatar IDs: `brush`, `pencil`, `palette`, `crayon`, `marker`, `easel`, `eraser`, `spark`.
- Clearly distinguish creating a room from joining one.
- Show room code and share action prominently after room creation.

### Lobby

- Make both player slots and their ready states immediately visible.
- Make host controls visually distinct from player controls.
- Keep room code/share controls easy to find.
- Settings should be understandable without reading a long explanation.
- Chat should not compete visually with readiness or match start.

### Drawing/game screen

The drawing screen is the most important functional screen.

- Give the canvas the largest practical area.
- Keep the canvas visually neutral and high contrast.
- Keep timer, word, round and scores easy to scan.
- Make drawing tools reachable without covering the canvas.
- Distinguish selected tools clearly.
- Make undo, redo, clear and submit actions easy to identify.
- Do not use decorative animation over the canvas.
- Make the locked/submitted state unmistakable.
- Ensure the opponent's drawing is never visible before the reveal.

### Reveal and evaluation

- Reveal both drawings at the same time.
- Make the transition feel rewarding but quick.
- Clearly show evaluation progress without implying a result before the server confirms it.
- Handle AI service errors with calm, actionable messaging.
- Do not display fabricated or partial scores as final results.

### Results

- Make winner, round score and cumulative score immediately understandable.
- Give both drawings equal visual importance.
- Use celebratory effects sparingly and respect reduced-motion preferences.
- Make Download and Rematch actions easy to find.
- Sudden Death should have a distinct but consistent visual treatment.

### Demo mode

- Clearly label the experience as DEMO MODE before and during play.
- Explain that the opponent and evaluation are simulated.
- Do not make simulated scores look like real AI evaluation.

## 7. Motion and feedback

Motion should make the game feel responsive and alive, not slow down the player.

Good uses:
- Button press feedback
- Ready-state confirmation
- Countdown transitions
- Score changes
- Simultaneous drawing reveal
- Match result celebration
- Small reactions and status transitions

Rules:
- Keep essential interactions immediate.
- Avoid long blocking animations.
- Avoid excessive bouncing, shaking or flashing.
- Respect `prefers-reduced-motion`.
- Never use animation as the only way to communicate a state.
- Provide visual feedback for important actions such as submitting a drawing, reconnecting and retrying evaluation.

## 8. Responsive behaviour

Support desktop, tablet and mobile layouts.

- Desktop: prioritize a spacious canvas and visible tool controls.
- Tablet: preserve a large canvas while adapting tool placement.
- Mobile: prioritize touch targets, avoid cramped controls and support portrait and landscape layouts.
- The canvas must resize without losing drawing content.
- Avoid horizontal scrolling for primary gameplay.
- Do not let overlays or toolbars obstruct essential drawing space.
- Test touch interactions and two-finger zoom/pan separately from one-finger drawing.

## 9. Accessibility

- Maintain readable text sizes and sufficient contrast.
- Use semantic HTML and accessible names for controls.
- Ensure keyboard focus is visible.
- Do not use colour as the sole indicator of player state or game outcome.
- Support keyboard interaction for non-canvas UI.
- Respect reduced-motion preferences.
- Provide clear error messages and recovery actions.
- Make important status updates accessible to assistive technology where practical.
- Keep drawing controls labelled and provide keyboard shortcuts where defined in `GAME_RULES.md`.

## 10. Design implementation rules

- `DESIGN.md` is the visual source of truth.
- `PRD.md` defines product scope; `GAME_RULES.md` defines gameplay behaviour; `ARCHITECTURE.md` defines technical boundaries.
- Do not change game rules or product scope to accommodate a visual treatment.
- Build reusable design tokens and components before duplicating styles across screens.
- Keep drawing interactions performant; avoid unnecessary React re-renders during pointer movement.
- Do not add a component library or animation library without explaining why it is needed and checking the project constraints.
- If a design decision is not specified here, propose a small, consistent solution and document any consequential decision.
- Before calling a screen complete, check desktop, tablet and mobile layouts, interaction states, keyboard focus and contrast.

## 11. Concept B — Creative Studio Mascots & Primitives (D2)

Implemented on `redesign/stitch-concept-b` in `client/src/index.css`, `client/index.html`, `client/src/features/guest/mascotAssets.ts`, and `client/src/components/ui/`:

- **Light Theme (`:root`, `:root[data-theme='light']`):** Warm Paper `#FAF6EE`, Surface Low `#F5F0E6`, Surface `#ECE5D5`, Surface High `#E2D9C5`, Ink/Outline `#1C1C17`, Muted `#605E58`, Outline Variant `#C9C6BF`, Cobalt Primary `#1D4ED8`, Tomato Secondary `#E63946`, Butter Tertiary `#FACC15`, Canvas Paper `#FFFFFF`, Success `#15803D`, Error `#BA1A1A`.
- **Dark Theme (`:root[data-theme='dark']`):** Deep Studio Charcoal `#141411` page, `#1D1C18` / `#26241F` / `#312E27` layered surfaces, warm archival text `#F5F0E6`, `#6B6557` outlines, `#090907` hard shadows, Cobalt `#3B82F6`, Tomato `#EF4444`, Butter `#FACC15`, preserving `#FFFFFF` `--studio-canvas-paper` for drawing accuracy.
- **Typography:** `Boogaloo` (display/headlines), `Capriola` (body/titles/labels), `Sometype Mono` (timers/room codes/scores) loaded via Google Fonts (`display=swap`) with system fallbacks.
- **Sketchbook Primitives:** `.sketch-grid` (`24px 24px` subtle cobalt lines), `.paper-shadow` (`4px 4px 0px`), `.paper-shadow-lg` (`5px 5px 0px`), `.paper-shadow-sm` (`2px 2px 0px`).
- **Reusable React Primitives:** `StudioShell`, `PaperCard`, `StudioButton`, `StickerBadge`, `MascotAvatar`, and `StudioModal` under `client/src/components/ui/`.
- **Mascot Mapping:** The 8 original PNGs in `assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/` map 1-to-1 to the existing `Avatar` IDs (`pencil` Specs Cat, `palette` Bandit Pal, `brush` Beret Fox, `marker` Inky Octo, `spark` Turbo Frog, `crayon` Crayon Bear, `easel` Fold Crow, `eraser` Rub Pup).
