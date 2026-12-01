# SKILLS.md — Draw Battle

This document is the index for project-specific AI coding skills and working workflows.

`AGENTS.md` contains project-wide instructions that apply to every task. This file identifies the specialised skills an agent should use for particular types of work. Detailed skill instructions can live in `skills/<skill-name>/SKILL.md` when the workflow becomes substantial.

## 1. How to use this file

Before starting a task:
1. Read `AGENTS.md` and the relevant project source documents.
2. Identify which skill or skills apply to the task.
3. Read the matching detailed skill file if it exists.
4. Follow the project's existing patterns before introducing new ones.
5. Implement the smallest complete change that satisfies the task.
6. Run the relevant checks and report what was actually verified.

Do not load every skill for every task. Use only the skills relevant to the work being performed.

## 2. Skill index

| Skill | Use when | Main responsibilities |
|---|---|---|
| `frontend-development` | Building or changing React screens and components | React architecture, component composition, state, routing, responsive UI |
| `ui-implementation` | Translating visual designs into the product | Design tokens, reusable components, visual consistency, accessibility |
| `canvas-engine` | Building drawing tools or canvas behaviour | Canvas API, pointer input, coordinate transforms, history, export |
| `realtime-multiplayer` | Implementing live player communication | Socket.IO events, room presence, reconnection, event validation and synchronization |
| `game-state-management` | Implementing match and round behaviour | Server-authoritative state machine, timers, submissions, scoring transitions |
| `backend-development` | Building APIs and backend modules | Express, TypeScript, service boundaries, validation, errors and database access |
| `ai-evaluation` | Integrating or changing drawing evaluation | Provider boundary, prompt/rubric, structured output, retries, quota handling |
| `testing-and-debugging` | Verifying features or investigating defects | Unit, integration and E2E tests, reproduction, regression prevention |
| `security-and-privacy` | Changing identity, rooms, sockets or stored user data | Authentication, authorization, validation, rate limits, data minimization |

These are project skill areas, not a requirement to install a separate package or external agent framework.

## 3. Skill details

### 3.1 frontend-development

**Use for:** React pages, feature components, hooks, navigation, client-side state and responsive behaviour.

**Technologies:** React, Vite, TypeScript, Tailwind CSS and the libraries already approved by the project.

**Guidelines:**
- Organize code by product feature rather than creating one large component tree.
- Keep components focused and make state ownership explicit.
- Separate reusable UI from feature-specific behaviour.
- Keep server-authoritative facts on the server; client state is a presentation and interaction layer.
- Handle loading, empty, error, disabled and disconnected states.
- Avoid unnecessary global state libraries and dependencies.
- Do not put drawing-engine implementation inside large page components.

**Verify:** TypeScript checks, lint, relevant component tests and responsive behaviour.

### 3.2 ui-implementation

**Use for:** Implementing or refining any visual screen or reusable component.

**Source of truth:** `DESIGN.md`.

**Guidelines:**
- Translate design tokens into reusable CSS/Tailwind tokens.
- Reuse common buttons, inputs, cards, dialogs and status components.
- Preserve the arcade/sketchbook visual direction without sacrificing readability.
- Keep the canvas neutral and uncluttered.
- Include hover, focus-visible, active, disabled and loading states as appropriate.
- Check contrast and do not rely on colour alone.
- Respect reduced-motion preferences.
- Avoid generic dashboard styling, excessive gradients, excessive glow and decorative clutter.
- Do not invent new colours or typography styles for individual screens without a reason.

**Verify:** Compare the implementation against `DESIGN.md`; inspect desktop, tablet and mobile layouts; test keyboard focus and important interaction states.

### 3.3 canvas-engine

**Use for:** Drawing surface, tools, pointer/touch input, history, zoom/pan, resize and image export.

**Technologies:** HTML Canvas API and browser pointer events.

**Guidelines:**
- Keep the drawing engine independent of React presentation components.
- Render local pointer input immediately; network synchronization must not block drawing.
- Use normalized coordinates (0 to 1) for persisted and synchronized drawing geometry.
- Handle device pixel ratio and canvas resizing without losing drawing content.
- Keep drawing state/history separate from transient UI state.
- Implement undo/redo predictably and ensure brush settings are associated with the correct stroke.
- Support the tools and behaviours defined in `GAME_RULES.md`.
- Keep grid overlays out of exported/evaluated artwork.
- Validate incoming drawing operations and apply sensible payload/history limits.
- Preserve local drawing data when synchronization fails.
- Do not add image upload, clipboard paste or selection tools unless product scope is explicitly changed.

**Verify:** Test each tool, undo/redo, clear/restore, resize, export, touch input, zoom/pan, normalized coordinate replay and synchronization failure behaviour.

### 3.4 realtime-multiplayer

**Use for:** Socket.IO connections, room membership, presence, lobby updates, chat, reactions, drawing synchronization and reconnection.

**Technologies:** Socket.IO client/server and shared TypeScript event contracts.

**Guidelines:**
- Authenticate socket connections using the guest session.
- Validate every client event and authorize it against the current room and player role.
- Treat the server as the source of truth for membership and match state.
- Keep event names, payloads and shared schemas in the agreed shared layer.
- Design handlers to tolerate duplicate, late or out-of-order messages where applicable.
- Use sequence numbers and snapshots/checkpoints for drawing synchronization.
- Do not broadcast private in-progress drawings to the opponent.
- Implement the disconnect grace period and reconnection behaviour from `GAME_RULES.md`.
- Never trust a client-provided timer, score, winner or player identity.
- Avoid introducing Redis or multi-instance infrastructure in V1.

**Verify:** Test two independent browser contexts, duplicate events, invalid room membership, disconnect/reconnect, stale events and drawing recovery.

### 3.5 game-state-management

**Use for:** Lobby readiness, countdowns, rounds, timers, submissions, evaluation transitions, Sudden Death, results and rematches.

**Technologies:** Backend TypeScript state machine and Socket.IO events.

**Guidelines:**
- Implement game transitions on the server.
- Model allowed states and transitions explicitly.
- Keep the lifecycle aligned with `GAME_RULES.md` and `ARCHITECTURE.md`.
- Use server-controlled timestamps/timers; clients display synchronized remaining time.
- Prevent a player from submitting twice or changing a drawing after it is locked.
- Reveal both drawings only after both submissions are secured or the round deadline policy is applied.
- Do not calculate official scores or winners in the browser.
- Make transitions idempotent where retries or duplicate events can occur.
- Persist important transitions and submissions according to the architecture.
- Do not invent a winner or score when evaluation fails.

**Verify:** Test normal rounds, early submissions, timeout submissions, ties, Sudden Death, disconnects, duplicate events and interrupted evaluation.

### 3.6 backend-development

**Use for:** Express routes, backend modules, service logic, validation, persistence and error handling.

**Technologies:** Node.js, Express, TypeScript, Zod, Prisma and PostgreSQL.

**Guidelines:**
- Keep the backend a modular monolith.
- Keep route handlers thin; put business logic in focused services.
- Validate request bodies, parameters and socket payloads with shared or server-side schemas.
- Keep database access behind clear module/service boundaries.
- Use Prisma migrations for schema changes; do not make undocumented production schema edits.
- Handle expected failures explicitly and return safe error messages.
- Keep secrets on the server and out of source control.
- Follow the data retention and recovery rules in the architecture.
- Do not add infrastructure or dependencies without demonstrating a V1 need.

**Verify:** API tests, validation/error-path tests, migration checks and relevant integration tests.

### 3.7 ai-evaluation

**Use for:** AI provider integration, drawing judgement, score parsing, retries, quotas and evaluation observability.

**Technologies:** Provider-independent judge interface and the currently approved AI provider.

**Guidelines:**
- Keep provider-specific code behind a provider-independent service boundary.
- Keep API keys server-only.
- Use the rubric in `GAME_RULES.md`: Recognizability 40, Key visual features 30, Relevance 15, Completeness 15.
- Validate model output against a strict schema before accepting it.
- Use the same model and rubric version for both players in a round.
- Blank drawings receive zero without an AI call.
- Apply the documented retry limit and avoid duplicate evaluation or score application.
- Respect provider quotas and the project budget; do not enable paid fallback without explicit approval.
- If evaluation fails, preserve match state and drawings and provide a retry path. Never fabricate a score.
- Keep demo evaluation simulated and clearly labelled as demo behaviour.

**Verify:** Test valid, malformed, blank, unrelated and ambiguous drawings; provider errors; quota exhaustion; retries; duplicate requests; and score idempotency.

### 3.8 testing-and-debugging

**Use for:** New features, bug fixes, refactors and release readiness.

**Technologies:** Vitest and Playwright, plus existing project checks.

**Guidelines:**
- Reproduce a bug before changing code whenever practical.
- Add a regression test for fixed defects.
- Test business rules independently of UI presentation.
- Use two browser contexts for real multiplayer flows.
- Cover success, failure, timeout, reconnect and duplicate-event cases for critical flows.
- Keep tests deterministic; control timers and mock external AI calls where appropriate.
- Do not claim a test passed unless it was run and its result inspected.
- Report checks that could not be run and why.

**Verify:** Relevant unit/integration/E2E tests, lint, type checks and a production build where appropriate.

### 3.9 security-and-privacy

**Use for:** Guest sessions, room access, socket events, chat/reporting, storage and data retention.

**Guidelines:**
- Store only a hash of guest session tokens in the database.
- Keep session secrets and AI provider keys server-side.
- Authorize every room action against the authenticated guest and current membership.
- Validate and limit drawing payload sizes, chat length and event frequency.
- Rate-limit sensitive endpoints and abuse-prone actions.
- Prevent users from joining or modifying rooms they do not belong to.
- Do not expose the opponent's private drawing before reveal.
- Minimize personal data and follow the retention rules in the PRD and game rules.
- Avoid logging tokens, secrets or unnecessary user content.
- Do not add tracking or analytics that collect more data than the product requires.

**Verify:** Test unauthorized room access, invalid/oversized payloads, rate limits, token handling, duplicate reports and data cleanup.

## 4. Skill selection examples

| Task | Skills to consult |
|---|---|
| Build the landing page | `frontend-development`, `ui-implementation`, `testing-and-debugging` |
| Add brush and eraser tools | `canvas-engine`, `frontend-development`, `testing-and-debugging` |
| Synchronize drawing strokes | `canvas-engine`, `realtime-multiplayer`, `security-and-privacy`, `testing-and-debugging` |
| Implement round countdown | `game-state-management`, `realtime-multiplayer`, `testing-and-debugging` |
| Add AI judging | `ai-evaluation`, `backend-development`, `game-state-management`, `testing-and-debugging` |
| Fix guest room access | `security-and-privacy`, `backend-development`, `realtime-multiplayer`, `testing-and-debugging` |

## 5. Detailed skill files

Create a separate `skills/<skill-name>/SKILL.md` only when:
- The workflow is substantial enough to need detailed step-by-step guidance.
- The skill has project-specific patterns that are reused across multiple tasks.
- Keeping the details in this index would make it difficult to navigate.

Do not create empty skill folders or placeholder files just to fill out the structure. The index is useful on its own.

Suggested initial detailed skills:
1. `skills/canvas-engine/SKILL.md`
2. `skills/realtime-multiplayer/SKILL.md`
3. `skills/game-state-management/SKILL.md`
4. `skills/ai-evaluation/SKILL.md`

Frontend, backend and testing can initially use the guidance in this file and be expanded when implementation reveals recurring patterns.

## 6. Relationship to the other project documents

- `AGENTS.md` — project-wide instructions and constraints for coding agents.
- `SKILLS.md` — index of specialised workflows and when to use them.
- `DESIGN.md` — visual identity, design system and interaction guidance.
- `PRD.md` — product goals, scope and requirements.
- `GAME_RULES.md` — authoritative game and room behaviour.
- `ARCHITECTURE.md` — system design, technology and responsibility boundaries.
- `IMPLEMENTATION_PLAN.md` — milestones, task sequence and acceptance criteria.

If a skill conflicts with a source-of-truth project document, follow the source-of-truth document and raise the conflict rather than silently changing the product or architecture.
