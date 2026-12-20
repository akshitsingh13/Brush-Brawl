# Stitch Design Integration Plan — Concept B (Creative Studio)

- **Branch:** `redesign/stitch-concept-b` (branched from `main` at `40aa3f68034ad07a1a19c977ebb6ab02ca94c5e2`)
- **Audit Date:** 2026-12-18
- **Source Export Path:** `assests/stitch_draw_battle_visual_identity/` *(note directory spelling `assests/` in repository; preserved unmodified per constraint)*
- **Status:** D1 Audit & Integration Plan only — no application code, assets, backend services, or dependencies modified.

---

## 1. Design Direction & Principles

Google Stitch **Concept B — Creative Studio** establishes a **"Warm Paper & Studio Pigments"** aesthetic:

- **Atmosphere & Craft:** Sunlit archival sketchbook paper (`#FAF6EE`) overlaid with a subtle blueprint/sketchbook grid, crisp `#1C1C17` charcoal-ink borders (`2px` standard, `4px` avatar rings), hard-edge tactile paper shadows (`4px 4px 0px #1C1C17` / `2px 2px 0px #1C1C17`), and bold primary pigments (Cobalt Blue, Tomato Red, Butter Yellow).
- **Functional Hierarchy:**
  - Warm paper (`#FAF6EE` / `#F5F0E6`) frames navigation, lobbies, and HUD chrome.
  - Pure white (`#FFFFFF` `canvas-paper`) is reserved for the active drawing surface and high-focus player/result cards so artwork colors remain true and unobstructed.
  - Interactive pills, stickers, and pressable buttons use subtle `translate(2px, 2px)` press feedback rather than soft SaaS blur shadows.
- **Zero-Regression Rule:** Visual redesign only. All existing state machines, Socket.IO contracts, API calls, `DrawingEngine` logic, and game rules remain untouched.

---

## 2. Exact Color Tokens

Extracted verbatim from `tailwind.config.theme.extend.colors` across all four Stitch `code.html` files:

| Token Name | Hex Value | Role / Usage |
| --- | --- | --- |
| `primary` | `#1D4ED8` | Cobalt Blue — primary CTAs (`Play Now`, `Submit Drawing`), host badges, room code emphasis, active tool |
| `on-primary` | `#FFFFFF` | Text/icons on `primary` |
| `primary-container` | `#DCE1FF` | Soft cobalt tint — active player pill, feature chips |
| `on-primary-container` | `#001551` | Text on `primary-container` |
| `secondary` | `#E63946` | Tomato Red — opponent highlight, secondary urgency, opacity bar |
| `on-secondary` | `#111111` | Text/icons on `secondary` |
| `secondary-container` | `#FFDAD8` | Soft tomato tint — timer pill, delete hover, badge chips |
| `on-secondary-container` | `#410007` | Text on `secondary-container` |
| `tertiary` | `#FACC15` | Butter Yellow — `Try Demo`, `Ready` badge, `Draw: <word>` prompt pill, logo badge, `Invite Friend` |
| `on-tertiary` | `#231B00` | Text/icons on `tertiary` |
| `tertiary-container` | `#FFF0CA` | Soft butter tint — callout pills, hover states |
| `on-tertiary-container` | `#3C2F00` | Text on `tertiary-container` |
| `surface` | `#FAF6EE` | Warm Paper — global page background |
| `surface-container-low` | `#F5F0E6` | Elevated card/rail background |
| `surface-container` | `#ECE5D5` | Secondary container / round pill / slider track |
| `surface-container-high` | `#E2D9C5` | Higher-emphasis warm paper surface |
| `on-surface` | `#1C1C17` | Charcoal Ink — primary text and ink outlines |
| `on-surface-variant` | `#605E58` | Muted ink — helper copy, secondary labels |
| `outline` | `#1C1C17` | Standard `2px` ink border |
| `outline-variant` | `#C9C6BF` | Subtle dividers inside cards/rails |
| `canvas-paper` | `#FFFFFF` | Pure white drawing canvas & primary arena cards |
| `on-canvas-paper` | `#1C1C17` | Ink on white canvas/cards |
| `success` | `#15803D` | Connected indicator (`2 / 2 Connected`), positive status |
| `on-success` | `#FFFFFF` | Text on `success` |
| `error` | `#BA1A1A` | Destructive / error states |
| `on-error` | `#FFFFFF` | Text on `error` |

**Dark Mode Consideration:** The existing app supports `System` / `Light` / `Dark` via `data-theme="light" | "dark"` in `client/index.html` and `client/src/index.css`. Stitch Concept B defines light-mode Warm Paper tokens (`darkMode: 'class'` is declared in Stitch config, without dark overrides). During D2, Light mode should adopt the exact Stitch tokens above, while Dark mode (`:root[data-theme='dark']`) must receive a harmonious dark-studio ink palette (preserving `#FFFFFF` `canvas-paper` for drawing accuracy and WCAG AA contrast).

---

## 3. Typography Specification

Extracted from the Stitch Google Fonts `<link>` and `fontFamily` / `fontSize` config:

- **Google Fonts:**
  - `Boogaloo` (`400`) — `display`, `headline`
  - `Capriola` (`400`) — `title`, `body`, `label`
  - `Sometype Mono` (`500`, `700`) — `mono` (timers, room codes, scores, sizes)
  - `Material Symbols Outlined` (`wght,FILL@100..700,0..1`) — UI iconography
- **Type Scale:**

| Token | Font Family | Size / Line Height | Letter Spacing | Weight | Usage |
| --- | --- | --- | --- | --- | --- |
| `display-lg` | `Boogaloo` | `56px` / `60px` | `-0.5px` | `400` | Desktop hero headline |
| `display-lg-mobile` | `Boogaloo` | `32px` / `36px` | `-0.25px` | `400` | Mobile hero headline |
| `headline-lg` | `Boogaloo` | `34px` / `38px` | `0px` | `400` | Top bar brand, player names, section titles |
| `headline-md` | `Boogaloo` | `20px` / `28px` | `0px` | `400` | Prompt word (`Draw: <word>`), subheadings |
| `title-md` | `Capriola` | `16px` / `22px` | `0px` | `400` | Primary button labels, card titles |
| `body-md` | `Capriola` | `14px` / `20px` | `0px` | `400` | Body copy, chat, modal text |
| `label-sm` | `Capriola` | `12px` / `16px` | `0.3px` | `400` | Badges, uppercase labels, HUD chips |
| `mono-lg` | `Sometype Mono` | `28px` / `32px` | `2px` | `700` | 6-character room code (`K7P492`) |
| `mono-md` | `Sometype Mono` | `14px` / `20px` | `0.4px` | `700` | Round counter (`RND 2/3`), timer (`00:38`) |

---

## 4. Spacing, Border, Shadow & Radius Tokens

- **Radii:** `sm: 6px`, `DEFAULT: 10px`, `md: 12px`, `lg: 16px`, `xl: 24px`, `full: 9999px` (pill CTAs, badges, avatars).
- **Spacing:** `gutter-xs: 4px`, `gutter-sm: 8px`, `gutter-md: 16px`, `gutter-lg: 24px`, `gutter-xl: 32px`, `section: 48px`, `page-margin: 24px`.
- **Borders:** `2px solid #1C1C17` on cards, buttons, inputs, pills; `4px solid` (`primary` or `secondary`) on lobby player avatar circles; `2px` `outline-variant` (`#C9C6BF`) internal dividers.
- **Shadows:**
  - `.paper-shadow`: `4px 4px 0px #1C1C17` (moodboard/workspace) or `5px 5px 0px #1C1C17` (landing/lobby cards & hero CTAs)
  - `.paper-shadow-sm`: `2px 2px 0px #1C1C17` or `3px 3px 0px #1C1C17` (badges, HUD bars, secondary pills)
- **Transitions:** `state-change: 100ms ease-out`, `surface-enter: 240ms cubic-bezier(0.2, 0, 0, 1)` (respecting `prefers-reduced-motion: reduce`).

---

## 5. Background Texture Implementation

Stitch defines `.sketch-grid` via pure CSS gradients (zero extra image HTTP requests):

```css
.sketch-grid {
  background-color: var(--studio-surface); /* #FAF6EE */
  background-image:
    linear-gradient(to right, rgba(29, 78, 216, 0.06) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(29, 78, 216, 0.06) 1px, transparent 1px);
  background-size: 24px 24px; /* 20px in moodboard, 24px in landing/lobby/workspace */
}
```

**Recommendation:** Implement `.sketch-grid` as a CSS utility/background on the outer app shell (`24px 24px`), keeping the HTML `<canvas>` inside `DrawingCanvas` solid `#FFFFFF` (`canvas-paper`) with its own optional toggleable drawing grid overlay strictly separated from the page background.

---

## 6. Mascot Asset Mapping (8 Characters)

All 8 characters are `1024 × 1024` 8-bit RGB PNGs in `assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/` and map 1-to-1 to the existing 8 `Avatar` enum values in `shared/src/schemas/guest.ts` / `client/src/features/guest/avatarDisplay.ts` without changing any backend schema:

| Existing `Avatar` ID | Stitch Display Name | `code.html` Alt Label | Original File Path (`assests/stitch_draw_battle_visual_identity/...`) |
| --- | --- | --- | --- |
| `pencil` | **Specs Cat** | `Sketch Cat` | `concept_b_creative_studio_moodboard_mascots/images/image_1.png` |
| `palette` | **Bandit Pal** | `Palette Raccoon` | `concept_b_creative_studio_moodboard_mascots/images/image_2.png` |
| `brush` | **Beret Fox** | `Brush Fox` | `concept_b_creative_studio_moodboard_mascots/images/image_3.png` |
| `marker` | **Inky Octo** | `Ink Octopus` | `concept_b_creative_studio_moodboard_mascots/images/image_4.png` |
| `spark` | **Turbo Frog** | `Doodle Frog` | `concept_b_creative_studio_moodboard_mascots/images/image_5.png` |
| `crayon` | **Crayon Bear** | `Crayon Bear` | `concept_b_creative_studio_moodboard_mascots/images/image_6.png` |
| `easel` | **Fold Crow** | `Origami Crow` | `concept_b_creative_studio_moodboard_mascots/images/image_7.png` |
| `eraser` | **Rub Pup** | `Eraser Pup` | `concept_b_creative_studio_moodboard_mascots/images/image_8.png` |

*(Note: `concept_b_landing_page/images/`, `concept_b_multiplayer_lobby/images/`, and `concept_b_drawing_workspace/images/` contain copies of subsets of these mascots, e.g., `image_1.png` = Specs Cat, `image_2.png` = Bandit Pal, `image_3.png` = Rub Pup, `image_5.png` = Crayon Bear.)*

**Integration Note:** Because we must not move/rename the original `assests/` files, Vite can import them directly via TypeScript asset imports from `../../../../assests/stitch_draw_battle_visual_identity/...` (or a Vite alias `@stitch-assets`), allowing Vite to bundle/hash them cleanly at build time while keeping `assests/` untouched.

---

## 7. Hero Illustration Mapping

- **Hero Artwork:** `assests/stitch_draw_battle_visual_identity/concept_b_landing_page/images/image_4.png`
- **Format & Dimensions:** `1376 × 768` PNG (landscape 16:9-ish)
- **Usage in Stitch:** Framed inside a `rounded-xl border-2 border-outline paper-shadow` card (`h-[360px] object-cover`) on the right 6 columns of the Landing Page, with a floating `"Round 1 · Prompt: Rocket"` badge and `"Crayon Bear • 94 pts vs Specs Cat • 88 pts"` pill overlay.

---

## 8. Stitch Screen to Existing React Component Mapping

**Current Styling Approach:** `client/package.json` does **not** install Tailwind CSS; `client/src/index.css` (1,032 lines) uses CSS custom properties (`:root`, `:root[data-theme='light']`, `:root[data-theme='dark']`) and semantic class names.

| Application Screen | Existing React Components | Current State / API / Socket Deps | Action Needed |
| --- | --- | --- | --- |
| **Landing & Guest Entry** | `App.tsx`, `GuestEntryForm.tsx`, `PreferencesQuickBar` | `createGuestSession()`, `fetchGuestSession()`, `guestPreferences` | **Restructure + Restyle:** Adopt 2-column Stitch hero layout (left: headline, `Play Now` -> guest form / room entry, `Try Demo`, mascot strip; right: hero illustration card). |
| **Room Entry** | `RoomEntryPanel.tsx` | `createRoom()`, `requestJoinRoom()`, `cancelJoinRequest()`, `outgoingJoinOutcome`, `inviteCode` | **Restyle + Light Restructure:** Card-based `Create Room` & `Join with Code` (`mono-lg` 6-char input), keeping all join-request status & expiry states. |
| **Multiplayer Lobby** | `LobbyScreen.tsx`, `PlayerSlotCard.tsx`, `RoomSettingsForm.tsx`, `LobbyChatPanel.tsx`, `ProfileEditor.tsx` | `useRoomSocket`, `room`, `pendingJoinRequests`, `chatMessages`, `startMatch` | **Restructure + Restyle:** Top bar with prominent `Room Code` pill + Copy/Invite + `2/2 Connected` pill; 12-col arena (8 cols: 2 player mascot cards + `VS` badge + host settings/start; 4 cols: lobby chat & join requests). |
| **Drawing Workspace** | `ActiveMatchScreen.tsx`, `DrawingWorkspace.tsx`, `DrawingToolbar.tsx`, `DrawingCanvas.tsx` | `useDrawingEngine`, `useDrawingSync`, `useDrawingShortcuts`, `useCanvasSurface`, `DrawingEngine` | **Restructure + Restyle:** Top HUD bar (`RND X/Y`, player mascot pills, `Draw: <word>` butter pill, timer pill, `Submit Drawing` CTA); 3-column desktop workspace (left tool rail, center `1200×900` white `DrawingCanvas`, right pigments/size/opacity/undo/redo/zoom/grid/export rail). |
| **Match Results & Reveal** | `RoundRevealPanel.tsx`, `MatchCompletionCard.tsx`, `NextRoundCountdown.tsx` | `useRoundReveal`, `useRoundResult`, `useEvaluationStatus`, `useMatchProgression`, `drawingShare.ts` | **Restructure + Restyle:** Apply Creative Studio cards, mascot avatars, rubric score bars, `NextRoundCountdown` pill, and PNG download/share controls (no Stitch mockup exists for this screen; follow moodboard tokens). |
| **Demo Mode** | `DemoMatchScreen.tsx` | `demoSession`, `demoOpponent`, `demoEvaluator`, `demoWords` | **Restyle:** Reuse the redesigned `DrawingWorkspace` and `RoundRevealPanel` visual framing while keeping simulated disclosure banner prominent. |
| **Settings** | `SettingsModal.tsx`, `PreferencesQuickBar` | `useAppPreferences`, `themeManager`, `audioManager` | **Restyle:** Paper-shadow modal with ink-outlined segmented controls for Theme, Text Size, Music, SFX. |
| **How to Play** | `HowToPlayModal.tsx` | Local modal open/close state + Escape handling | **Restyle:** Paper-shadow modal with numbered Creative Studio step badges. |
| **Profile Editing** | `ProfileEditor.tsx`, `avatarDisplay.ts` | `updateGuestProfile()`, `AVATAR_DISPLAY` | **Restructure Avatar Picker + Restyle:** Render the 8 mascot PNGs with character names (`Beret Fox`, `Crayon Bear`, etc.) instead of emoji symbols. |
| **Reactions, Chat & Rematch** | `MatchReactionBar.tsx`, `MatchChatPanel.tsx`, `MatchCompletionCard.tsx` | `useMatchSocial`, `socket` events | **Restyle:** Ink-outlined sticker reaction buttons, compact studio chat drawer/panel, `Play Again` & `Return to Lobby` pills. |

---

## 9. Proposed Reusable Design-System Components

Create a lightweight UI primitive layer under `client/src/components/ui/` (pure React + semantic CSS classes in `index.css`, requiring zero new npm dependencies):

1. `StudioShell` — Top header bar + `.sketch-grid` warm paper background + `PreferencesQuickBar` slot.
2. `PaperCard` — `#FAF6EE` / `#F5F0E6` / `#FFFFFF` surface with `2px solid #1C1C17` border, configurable radius (`lg`/`xl`), and `.paper-shadow` / `.paper-shadow-sm`.
3. `StudioButton` — Variants: `primary` (`#1D4ED8`), `tertiary` (`#FACC15`), `secondary` (`#E63946`), `neutral` (`#F5F0E6`), `danger` (`#BA1A1A`); pill radius, ink border, press translation.
4. `StickerBadge` — Pill tags for `Host`, `Ready`, `RND 2/3`, `2 / 2 Connected`, `Draw: <word>`, and timer chips.
5. `MascotAvatar` — Renders the mapped 1024×1024 PNG for any `Avatar` ID (`brush`..`spark`) with circular ink border (`2px` HUD / `4px` lobby) and optional `title`/alt text.
6. `StudioModal` — Accessible dialog wrapper (`role="dialog"`, `aria-modal="true"`, Escape close) shared by `SettingsModal` and `HowToPlayModal`.

---

## 10. Responsive Layout Strategy

- **Desktop (`≥ 1024px`):** Matches Stitch 12-column grids: Landing (6+6), Lobby (8+4), Drawing Workspace (1-col left tool rail + 9-col canvas + 2-col right properties rail inside `max-w-[1400px]`).
- **Tablet (`768px – 1023px`):** Landing stacks hero copy above hero card; Lobby stacks player arena above chat; Drawing Workspace places tools/properties into compact horizontal strips above/below the canvas so canvas area stays maximized.
- **Mobile (`320px – 767px`):** Uses `display-lg-mobile` (`32px`), collapses top HUD pills cleanly without horizontal overflow (`overflow-x-hidden`), keeps touch targets `≥ 44×44px` on `DrawingToolbar`, and places color/size/undo controls in a touch-safe bottom/top tray.

---

## 11. Accessibility Considerations

- **Contrast:** `#1C1C17` ink on `#FAF6EE` (`~15.5:1`), `#FFFFFF` on `#1D4ED8` (`~6.7:1`), `#231B00` on `#FACC15` (`~11.8:1`) all exceed WCAG AA. Verify `#111111` on `#E63946` (`~4.9:1`, passes AA for normal/large text, or use `#FFFFFF` for small text if needed).
- **Focus & Motion:** Preserve `:focus-visible` high-contrast ring (`3px solid`) and `@media (prefers-reduced-motion: reduce)` disabling button press translations/animations.
- **Text Scaling:** Keep `:root[data-text-size='small' | 'default' | 'large']` (`14px` / `16px` / `18px`) and use `rem` units for UI text so user accessibility preferences continue working.
- **Iconography:** Use `aria-hidden="true"` on decorative Material Symbols / SVG icons paired with visible labels or `aria-label` on icon-only toolbar buttons (`Undo`, `Redo`, `Clear`).

---

## 12. Ordered Implementation Roadmap

1. **D2 — Design Tokens, Fonts & UI Primitives:** Add Google Fonts (`Boogaloo`, `Capriola`, `Sometype Mono`) and Material Symbols (or inline SVG equivalents for offline/E2E reliability — see §13), implement Creative Studio CSS variables (Light + Dark mode) and `.sketch-grid` / `.paper-shadow` utilities in `client/src/index.css`, build `MascotAvatar` + `client/src/components/ui/` primitives, and update `avatarDisplay.ts`.
2. **D3 — Landing, Guest Entry & Room Entry:** Redesign `GuestEntryForm`, `RoomEntryPanel`, `SettingsModal`, `HowToPlayModal`, and top header using the Stitch Landing layout and hero artwork (`image_4.png`).
3. **D4 — Multiplayer Lobby & Profile Editor:** Redesign `LobbyScreen`, `PlayerSlotCard`, `RoomSettingsForm`, `LobbyChatPanel`, and `ProfileEditor` with the 8-mascot picker and Stitch Lobby layout.
4. **D5 — Drawing Workspace, Results, Reveal & Demo Mode:** Redesign `ActiveMatchScreen`, `DrawingWorkspace`, `DrawingToolbar`, `RoundRevealPanel`, `MatchCompletionCard`, `NextRoundCountdown`, `MatchReactionBar`, `MatchChatPanel`, and `DemoMatchScreen`.
5. **D6 — Cross-Viewport QA & E2E Verification:** Run full Vitest + Playwright E2E suite (including `m74ResponsiveAndA11y.spec.ts` across `320px–1920px`), visual inspection, and update `DESIGN.md`.

---

## 13. Risks & Unresolved Design Questions

1. **CSS Architecture (Tailwind vs. Custom CSS):** `client/package.json` does not currently include Tailwind CSS. **Recommendation:** Implement Stitch tokens via CSS custom properties and semantic classes in `client/src/index.css` (zero new dependencies, preserves existing tests/build). Confirm if you prefer installing Tailwind CSS v4 instead.
2. **Google Fonts & Material Symbols in Offline/Playwright E2E:** External `<link href="https://fonts.googleapis.com/...">` works in browsers with internet access, but Playwright tests or restricted environments may fall back to system fonts/ligature text if Material Symbols fail to load. **Recommendation:** Keep crisp fallback system fonts and use inline SVGs (or bundled icons) for critical toolbar/HUD icons instead of relying solely on Material Symbols font ligatures.
3. **Dark Mode Palette:** Stitch Concept B specifies only the Light ("Warm Paper") palette. Need approval on a dark-ink studio palette for `:root[data-theme='dark']` so the existing Theme toggle in `SettingsModal` remains functional.
4. **Reveal / Results & Modal Screens:** Stitch provides 4 screens (Moodboard, Landing, Lobby, Drawing Workspace); Reveal/Results, NextRoundCountdown, Settings, and How to Play will be designed in D2–D5 using the exact Moodboard tokens.
5. **Asset Directory Spelling (`assests/`):** The Stitch export resides at `assests/stitch_draw_battle_visual_identity/`. Kept untouched per constraint; Vite imports will reference this exact path.
