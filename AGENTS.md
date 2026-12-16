# AGENTS.md — Draw Battle

This file provides project-wide instructions for AI coding agents and human contributors working in the Draw Battle repository.

## 1. Project context

Draw Battle is a browser-based, casual **1v1 private-room drawing game**.

Two players join a private room, receive the same word, draw independently against a server-controlled timer, reveal their drawings together and receive AI-generated scores. Scores accumulate across rounds. A tied match enters Sudden Death.

V1 uses guest identities; there are no user accounts, public matchmaking, spectators, leaderboards or persistent match history.

The project is intended to be a polished, publicly accessible portfolio project. Prioritize sound engineering, understandable code, reliability and honest documentation over unnecessary complexity.

## 2. Read the project documents and relevant skills first

Before implementing or changing a feature, consult the relevant project documents:

1. `docs/PRD.md` — product vision, requirements, priorities, launch constraints and success criteria.
2. `docs/GAME_RULES.md` — authoritative gameplay, room, drawing, scoring, disconnect and social behaviour.
3. `docs/ARCHITECTURE.md` — V1 system boundaries, stack, data flow, persistence and technical decisions.
4. `DESIGN.md` — visual identity, design tokens, screen-level direction, interaction states and accessibility.
5. `docs/IMPLEMENTATION_PLAN.md` — milestone order, tasks and acceptance criteria.
6. `SKILLS.md` — index of specialised project workflows and guidance.
7. The relevant detailed skill file under `skills/<skill-name>/SKILL.md`, when the task matches one.

Do not read every detailed skill for every task. Use `SKILLS.md` to select only the skill files relevant to the current work.

### Source-of-truth rules

- `docs/PRD.md` is authoritative for product scope and priorities.
- `docs/GAME_RULES.md` is authoritative for game behaviour and detailed rules.
- `docs/ARCHITECTURE.md` is authoritative for the agreed V1 technical design.
- `DESIGN.md` is authoritative for visual direction and UI behaviour.
- `docs/IMPLEMENTATION_PLAN.md` is the delivery checklist derived from the above documents.
- `SKILLS.md` is the skill index; detailed `skills/*/SKILL.md` files provide specialised implementation workflows. Skills do not override the source-of-truth documents.
- If documents or skill instructions conflict, do not silently choose one. Follow the source-of-truth hierarchy above, identify the conflict and ask for clarification or propose a documented resolution.
- If a skill recommends behaviour that conflicts with `docs/PRD.md`, `docs/GAME_RULES.md`, `docs/ARCHITECTURE.md` or `DESIGN.md`, follow the relevant source-of-truth document and flag the skill guidance for correction.
- Do not invent missing product decisions. Mark them as open and ask before making a consequential choice.
- When a confirmed decision changes, update the relevant documentation in the same task.

## 3. V1 technology constraints

Use the agreed stack unless the project owner explicitly approves a change:

- Frontend: React, Vite, TypeScript and Tailwind CSS.
- Drawing: HTML Canvas API.
- Client realtime: Socket.IO Client.
- Backend: Node.js, Express, TypeScript and Socket.IO.
- Database: Supabase PostgreSQL.
- Database access: Prisma.
- Validation: Zod.
- Image storage: Supabase Storage when retained images are required.
- Initial AI provider: NVIDIA (`nvidia/nemotron-3.5-super-vl-120b-a12b` via `https://integrate.api.nvidia.com/v1`, OpenAI-compatible chat completions), subject to quota/trial-term checks and drawing-quality validation *(supersedes earlier Gemini API candidate)*.
- Testing: Vitest and Playwright.
- Repository: monorepo with `client/`, `server/` and `shared/`.

Do not add Redis, Kafka, microservices, Kubernetes, a separate AI server, distributed Socket.IO adapters or another paid infrastructure dependency for V1 without explicit approval and a demonstrated need.

Do not add a new state-management, drawing, UI or networking library when the existing stack can reasonably meet the requirement. Explain the benefit and cost before introducing a significant dependency.

## 4. Budget and external services

The available project budget is approximately **₹100–₹200 maximum**.

- Prefer free tiers and no-cost development tools.
- Verify current pricing, quotas, retention, inactivity and payment requirements before recommending or configuring a provider.
- Never assume a free tier is unlimited or production-available.
- Do not enable paid usage, billing upgrades or paid fallback behaviour without explicit approval.
- Keep AI API usage limited to actual live-round judging; demo mode must not call the real AI API.
- If a provider quota is exhausted, preserve the drawings and match state, show a clear message and allow retry when service becomes available.
- Never silently switch to a paid model or inconsistent scoring method.

## 5. Design-system and UI requirements

`DESIGN.md` is the visual source of truth for Draw Battle.

- Follow the defined playful arcade × creative sketchbook × modern multiplayer direction.
- Keep the experience energetic and expressive, but polished and readable rather than childish or visually noisy.
- Use the documented colour roles and design tokens; do not scatter arbitrary hex values throughout components.
- Keep the drawing canvas neutral, high-contrast and uncluttered. Decorative UI must not obstruct drawing.
- Use consistent typography, spacing, radii, borders, shadows and reusable component variants.
- Implement appropriate default, hover, focus-visible, active, disabled, loading, error and success states.
- Make the landing page, lobby, game HUD, drawing workspace, reveal and results screens visually coherent.
- Ensure responsive behaviour for desktop, tablet and mobile, including touch-safe controls.
- Respect accessibility requirements: readable contrast, semantic controls, keyboard focus, reduced motion and non-colour-only status cues.
- Avoid generic SaaS dashboard styling, excessive gradients/glows, unnecessary animation and decorative clutter.
- Do not introduce a new UI component or animation library without explaining the need and checking the existing stack.
- If a visual decision is not specified, choose a restrained consistent solution and update `DESIGN.md` when it becomes a lasting design decision.

A task that changes UI should consult both `DESIGN.md` and the `ui-implementation` guidance in `SKILLS.md`. For React screen/component work, also consult `frontend-development` guidance.

## 6. Architecture and responsibility boundaries

### General

- Use a modular monolith for the backend.
- Keep the frontend, backend and shared contracts in the monorepo.
- Keep modules focused and avoid unnecessary abstraction.
- The backend is authoritative for room membership, permissions, game state, timers, submissions, evaluations, scores and winners.
- The frontend is responsible for presentation and responsive interaction, not official game decisions.

### Frontend

- Organize code by feature.
- Keep the drawing engine independent of React components.
- Render local drawing input immediately; synchronize separately.
- Separate authoritative match state from transient UI state.
- Reuse the same drawing engine in live and demo modes.
- Do not introduce a global state library without a concrete need.

### Backend

- Socket handlers should validate, authorize and delegate to module services.
- Do not put core game rules in socket handlers, route handlers or UI components.
- Keep database access behind clear module/service boundaries.
- Keep AI provider-specific code behind the judging service boundary.
- Keep provider credentials on the server only.

### Shared package

- Put shared TypeScript types, Zod schemas, socket event contracts and constants in `shared/`.
- Avoid duplicating event names or payload definitions between client and server.
- Do not import server-only code into the frontend.

## 7. Game correctness rules

- Implement game flow as an explicit state machine.
- Reject invalid state transitions.
- The server owns all official timers and deadlines; client timers are display-only.
- Validate player identity, room membership, role, round and state for every gameplay event.
- A player may submit at most once per round.
- Reject submissions after the round closes.
- Prevent duplicate evaluation and duplicate score awards.
- The server calculates official scores and match outcomes.
- Do not reveal the opponent's drawing during an active round.
- Reveal both drawings together after both submissions are secured.
- Do not declare a winner until both required evaluations have completed.
- Follow the disconnect grace period, refresh/reconnect, Sudden Death and rematch behaviour in `docs/GAME_RULES.md`.
- Do not trust client-provided scores, host status, timer values or winner declarations.

## 8. Drawing-engine rules

- Use the logical canvas coordinate system and normalized coordinates as defined by the architecture.
- Keep rendering dimensions separate from logical drawing dimensions.
- Preserve drawing state through resize and orientation changes.
- Batch drawing operations instead of sending a network event for every pointer sample.
- Use operation sequence numbers and snapshot versions for synchronization and recovery.
- Validate operation type, coordinates, point counts, brush sizes and payload size on the server.
- Grid and interface overlays must not be included in exported drawings or AI evaluation.
- Preserve local drawing data when synchronization fails.
- Do not add image upload, clipboard paste, selection or other out-of-scope tools to V1.

## 9. Database, persistence and privacy

- Use Prisma for database access and migrations.
- Use database constraints and transactions for operations that must be unique or atomic.
- Design critical writes to be idempotent.
- Store image references in PostgreSQL, not image binaries.
- Store only the hash of guest session tokens, never raw tokens.
- Persist critical game transitions, accepted submissions, evaluations, scores and recovery checkpoints.
- Treat backend memory as temporary; it is not durable across restarts.
- Clean up expired room/match data and temporary images according to the documented retention rules.
- Do not log session tokens, unnecessary personal information, private report contents or drawing/chat payloads.
- Do not add persistent profiles, match history or a gallery to V1.

## 10. AI judging rules

- Use the provider-independent `DrawingJudge` contract (`server/src/modules/ai-judge/judge.contract.ts`); keep all provider adapters inside `server/src/modules/ai-judge/` and never call AI providers from client code.
- Select the active provider via server-side configuration (`AI_PROVIDER`, `AI_MODEL`, and provider-specific credentials such as `NVIDIA_API_KEY` / `NVIDIA_BASE_URL`). Never use a `VITE_` prefix for provider credentials.
- Keep the AI key in server-side environment variables.
- Apply the same model and rubric version to both players in a match.
- Use the agreed rubric:
  - Recognizability: 40
  - Key visual features: 30
  - Relevance: 15
  - Completeness: 15
- Blank drawings receive zero without an AI request.
- Unrelated drawings are still evaluated.
- Validate model output using the shared/appropriate Zod schema.
- Calculate and validate the official score server-side.
- Store model ID, rubric version, evaluation status and scores.
- Respect the maximum of three total attempts.
- Preserve drawings and match state if evaluation fails; allow retry without duplicate scoring.
- Do not silently change providers, use a fallback scoring method or incur paid usage.
- Do not claim a model is fair or accurate without testing it against a representative drawing set.

## 11. Security requirements

- Authenticate HTTP and Socket.IO requests with the guest session.
- Use secure, HttpOnly cookies in production.
- Apply authorization checks to every room and gameplay operation.
- Validate all external input at system boundaries.
- Apply rate limits to room creation/joining, chat and other abuse-prone events.
- Restrict drawing payload sizes, image dimensions and operation counts.
- Protect against duplicate tabs/session conflicts according to the game rules.
- Keep secrets out of source control and frontend bundles.
- Never disable security checks merely to make local testing easier; use explicit development-only configuration where required.

## 12. Specialised skill usage

`SKILLS.md` is the index for the project's specialised workflows. Consult the relevant detailed skill file when working in that area:

- `skills/canvas-engine/SKILL.md` — Canvas API, pointer/touch input, drawing tools, history, viewport transforms, export and drawing synchronization.
- `skills/realtime-multiplayer/SKILL.md` — Socket.IO, private rooms, presence, event contracts, synchronization and reconnection.
- `skills/game-state-management/SKILL.md` — server-authoritative lifecycle, countdowns, timers, submissions, scoring, Sudden Death and rematches.
- `skills/ai-evaluation/SKILL.md` — AI judge boundary, scoring rubric, structured output, retries, quotas and evaluation persistence.

`SKILLS.md` also describes the frontend, UI implementation, backend, testing and security skill areas. Use that index to identify the applicable guidance even when a separate detailed skill file does not exist yet.

### Skill selection rules

- Read only the skills relevant to the task; a task may require more than one.
- **Mandatory across all implementation phases:** Always read and follow `.agents/skills/ai-slop-cleaner/SKILL.md` to prevent AI-generated code slop, duplication, dead code, unnecessary abstractions, and error-masking fallbacks.
- For a UI task, consult `ui-implementation` and, when building React screens/components, `frontend-development`.
- For canvas behaviour, consult `canvas-engine`; if strokes are synchronized, also consult `realtime-multiplayer`.
- For socket or room communication, consult `realtime-multiplayer` and `security-and-privacy`.
- For official match flow or scoring transitions, consult `game-state-management`; for AI scoring integration, also consult `ai-evaluation`.
- For API/database work, consult `backend-development` and the relevant security/testing guidance.
- For bug fixes and feature work, consult `testing-and-debugging` guidance and add regression coverage where practical.
- Detailed skills supplement these instructions; they do not grant permission to expand V1 scope, change game rules, alter architecture or incur costs.
- Do not create duplicate copies of external skill repositories inside the project. Keep project-specific skills in `skills/` and record any adopted external skill source/version in project setup documentation if it becomes a dependency of the workflow.
- If a required skill file is missing, use the relevant guidance in `SKILLS.md`, follow the source-of-truth documents and avoid inventing unsupported project conventions.

## 13. Code quality and implementation practices

- Use TypeScript types rather than `any`; if `any` is unavoidable, explain why and keep it narrowly scoped.
- Prefer small, focused functions and modules.
- Use clear names that reflect game/product concepts.
- Avoid deeply nested conditionals and oversized components/services.
- Keep business logic testable without a browser or live AI API where possible.
- Handle errors explicitly; do not swallow exceptions.
- Avoid premature abstractions and speculative extensibility.
- Do not duplicate source-of-truth state unnecessarily.
- Do not add dependencies without explaining why they are needed.
- Follow the existing formatting, linting and naming conventions once established.
- Do not rewrite unrelated files or refactor unrelated systems as part of a small feature task.

## 14. Testing expectations

Add tests with the feature, not as a final afterthought.

Use Vitest for:

- Game state transitions and scoring.
- Room and host permissions.
- Submission validation and idempotency.
- Drawing-operation validation.
- AI response validation.
- Reconnection and recovery logic.

Use Playwright for:

- Room creation and joining.
- Two-player end-to-end matches using two independent browser contexts.
- Drawing synchronization.
- Timer and round transitions.
- Disconnect, reconnect and refresh.
- Results, rematch and demo mode.

When reporting test status:

- State the exact command executed.
- State whether it passed or failed.
- Do not claim tests passed if they were not run.
- Distinguish automated tests from manual checks.
- Record untested paths and known limitations.

Do not invent package scripts. Inspect `package.json` and use the commands that actually exist. If a needed script is missing, propose or add it deliberately.

## 15. Documentation and change management

When implementing a task:

1. Identify the relevant requirements and acceptance criteria.
2. Inspect the existing code before proposing changes.
3. Explain the intended approach briefly for non-trivial work.
4. Implement the smallest coherent change.
5. Add/update tests.
6. Run relevant checks.
7. Update the relevant documentation if behaviour, architecture, setup, design tokens or decisions changed. If visual direction changes, update `DESIGN.md`; if a specialised workflow changes, update its `skills/*/SKILL.md` and the `SKILLS.md` index if needed.
8. Summarize changed files, verification performed and remaining risks.

If implementation reveals a contradiction or missing decision:

- Stop before making a consequential assumption.
- Explain the issue and offer a recommended option.
- Wait for approval when the decision affects product behaviour, security, cost, data retention or architecture.

Do not mark a task complete merely because code was generated.

## 16. Out-of-scope features for V1

Do not implement these unless the project owner explicitly changes V1 scope:

- Public matchmaking or public rooms.
- More than two active players or spectator mode.
- User accounts or social login.
- Global leaderboard, persistent rankings, match history or gallery.
- Additional game modes.
- Persistent cosmetics, unlockables, badges or titles.
- Unrestricted in-round text chat.
- Image upload, clipboard image paste, copy/paste or selection tools.
- Stylus-specific optimization or pressure sensitivity.
- Redis, Kafka, microservices, Kubernetes or multi-instance scaling.
- Automatic paid AI fallback or multiple AI providers.
- Native desktop/mobile applications or PWA installation.
- Ads or monetization.

## 17. Definition of done

A task is done only when:

- It satisfies the relevant PRD and game-rule requirements.
- It follows the agreed architecture.
- Inputs and permissions are validated.
- Relevant tests have been added and run.
- Errors and failure states are handled.
- No secrets or unnecessary private data are exposed.
- Documentation is updated where necessary.
- Known limitations and deferred work are stated honestly.

A milestone is complete only when its acceptance criteria in `docs/IMPLEMENTATION_PLAN.md` have been verified.
