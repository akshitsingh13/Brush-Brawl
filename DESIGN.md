# DESIGN.md — Draw Battle

This document defines the visual and interaction direction for Draw Battle V1. It is the source of truth for the product's visual language and UI behaviour.

The design should feel like a polished indie arcade game built around drawing, creativity and friendly competition.

## 1. Design direction

**Core direction:** Playful arcade × creative sketchbook × modern multiplayer game.

Draw Battle should feel energetic, expressive and welcoming. It should have the personality of a small indie party game, not a generic SaaS dashboard and not a children's learning app.

### Brand personality

- Playful and expressive
- Creative and artistic
- Competitive, but friendly
- Energetic without being visually exhausting
- Approachable and easy to understand
- Polished enough to feel like a real shipped game

### Visual principles

1. **Playful, not childish:** use expressive shapes, bold type and delightful details while keeping the interface mature and carefully composed.
2. **Arcade-inspired:** use clear score displays, round indicators, timers, strong buttons and satisfying feedback.
3. **Creative texture:** use occasional doodles, sketch marks, hand-drawn accents and sticker-like illustrations.
4. **Colour with purpose:** use a controlled palette. Bright colours should communicate hierarchy, action or game state rather than decorate every surface.
5. **Canvas-first:** the drawing surface is the main tool. Keep it clean, high-contrast and free from decorative clutter.
6. **Readable at a glance:** players should quickly understand whose turn it is, how much time remains, what action is available and what happened.
7. **Consistent interaction:** the same component should look and behave consistently throughout the product.

## 2. Colour system

The following is the proposed starting palette. Treat it as a design direction, not a final immutable token set. Validate contrast and real screen combinations before implementation.

| Token | Starting value | Intended use |
|---|---|---|
| Arcade background | `#17152B` | Main dark application background |
| Coral | `#FF5C7A` | Primary playful accent, important actions |
| Arcade yellow | `#FFC857` | Timer emphasis, highlights, rewards |
| Electric cyan | `#5CE1E6` | Secondary accent, player/status information |
| Playful violet | `#A78BFA` | Supporting accent, selected states |
| Warm paper | `#F7F3E8` | Light surfaces and drawing-related panels |
| Ink | `#242238` | Text on light surfaces |
| Muted text | `#A7A3B8` | Secondary text on dark surfaces |
| Success | `#65D69A` | Successful/ready/connected states |
| Warning | `#FFC857` | Warnings and time pressure |
| Error | `#FF6B6B` | Errors, destructive actions and disconnect warnings |

### Colour rules

- Use semantic tokens such as `background`, `surface`, `text`, `primary`, `secondary`, `success`, `warning` and `danger` in components.
- Do not scatter raw hex values through application components.
- Keep text/background combinations accessible. Do not rely on colour alone to communicate a state.
- Use the warm-paper surface for the drawing canvas unless usability testing demonstrates a better choice.
- The drawing canvas should remain neutral; the surrounding interface can carry the stronger arcade palette.
- Establish light and dark theme behaviour deliberately. The arcade direction may use a dark default shell, but essential content must remain readable in either supported theme.
- Do not introduce extra accent colours without a clear semantic or visual reason.

## 3. Typography

Typography should feel bold and expressive for game moments, while remaining highly readable for instructions and controls.

### Type hierarchy

- **Display:** landing-page hero, match result and major game moments. Bold, expressive, short lines.
- **Heading:** page and panel titles. Strong weight and compact spacing.
- **Body:** instructions, descriptions, chat and explanatory text. Prioritize readability.
- **Label:** buttons, tool names, status labels and metadata. Clear and concise.
- **Numeric/game:** timer, scores and round counters. Use tabular numerals where possible so changing values do not shift layout.

Choose a small, consistent font system during implementation. Do not load many font families or weights. Use a distinctive display face only if it remains legible; pair it with a highly readable interface font.

## 4. Shape, spacing and depth

- Prefer rounded, friendly geometry for cards, buttons and panels.
- Use a consistent radius scale rather than arbitrary rounding.
- Use spacing tokens and a consistent layout grid.
- Use strong borders, subtle shadows or layered surfaces to create arcade-like depth.
- Avoid excessive glassmorphism, blur, gradients and glowing effects.
- Use decorative outlines, sticker-like shapes and hand-drawn details sparingly.
- Reserve the strongest visual emphasis for the primary action and important game information.

Suggested starting shape language:
- Small controls: compact rounded corners.
- Buttons and inputs: medium rounded corners.
- Cards and panels: larger rounded corners.
- Dialogs and overlays: large rounded corners, clear separation from the background.

Final numeric spacing, radius and shadow tokens should be set in the design implementation after the first screen prototypes.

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

## 11. Open design decisions

These should be resolved through prototypes and testing rather than guessed:
- Final display and interface font families
- Final numeric spacing, radius and shadow tokens
- Whether the default application theme is dark-only or supports both dark and light
- Final player colour assignments and how they remain distinguishable for colour-blind users
- Exact mobile toolbar layout
- Final animation timings and sound feedback
