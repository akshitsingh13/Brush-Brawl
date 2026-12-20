# Draw Battle — V1 Implementation Plan

**Status:** Proposed delivery plan  
**Scope:** V1 only  
**Depends on:** `PRD.md`, `GAME_RULES.md`, `ARCHITECTURE.md`, `DESIGN.md`, `AGENTS.md`, `SKILLS.md`

This plan turns the approved V1 product requirements and architecture into an implementation sequence. It is a delivery guide, not permission to silently remove requirements. If a confirmed requirement must be deferred, record that decision and its impact.

---

## 1. Delivery principles

1. Build a working end-to-end slice before polishing secondary features.
2. Keep the backend authoritative for rooms, timers, submissions, scoring and match outcomes.
3. Implement and test game rules as explicit state transitions.
4. Keep drawing logic independent of React UI components.
5. Persist critical state and make submission/evaluation operations idempotent.
6. Keep the AI provider behind the provider-independent `DrawingJudge` boundary; NVIDIA Nemotron 3.5 Super VL (`nvidia/nemotron-3.5-super-vl-120b-a12b`) is the selected initial provider *(superseding the earlier Gemini API candidate)*, subject to trial-term, quota and quality testing.
7. Prefer free tiers, verify current limits and never assume uninterrupted free hosting.
8. Do not introduce Redis, queues, microservices or multi-instance infrastructure in V1.
9. Do not claim a feature or test is complete until it has been implemented and verified.
10. Keep `PRD.md`, `GAME_RULES.md`, `ARCHITECTURE.md`, `DESIGN.md`, `AGENTS.md` and relevant skill files aligned when decisions change.
11. Work collaboratively and incrementally: understand the task, plan it, implement a small change, verify it and review it before continuing.
12. Use AI coding agents as implementation assistants, not as substitutes for understanding, design decisions or verification.
13. Complete milestones in dependency order. Do not begin a dependent milestone while the previous milestone's exit gate is failing.
14. Keep each sub-phase small enough to review and test independently; prefer multiple focused commits over one large milestone commit.


## 2. Collaborative implementation workflow

This project will be implemented **phase-wise and collaboratively**, not generated all at once.

### Roles

**You — project owner and developer**
- Understand the goal and expected behaviour of each task before implementation.
- Make product and architecture decisions when a decision is required.
- Run the application and tests locally.
- Review generated code, ask questions and approve milestone completion.
- Commit verified changes and maintain the repository.

**ChatGPT — planning, teaching and technical review**
- Explain the concepts needed for the current task before implementation.
- Break the task into small, ordered implementation steps.
- Explain file responsibilities, data flow, trade-offs and likely failure cases.
- Help write focused prompts for Antigravity when code generation is useful.
- Review code, debug errors and check implementation against project documents.
- Help verify acceptance criteria; never claim a check passed unless its result was actually observed.

**Antigravity or another coding agent — implementation assistant**
- Work only on the current, explicitly scoped task.
- Read `AGENTS.md` and the relevant project documents and skills.
- Inspect the existing code before editing.
- Make focused changes and explain the files changed.
- Run available checks and report exact results.
- Avoid unrelated refactors, unapproved dependencies and scope expansion.

### Standard task cycle

Every sub-phase follows this cycle:

1. **Understand:** State the user-visible outcome and why the feature is needed.
2. **Learn:** Explain the concepts, APIs and terminology needed for the task.
3. **Design:** Agree on data flow, component/service responsibilities and edge cases before coding.
4. **Plan:** List the exact small tasks and likely files to inspect or change. File names are provisional until the repository is inspected.
5. **Implement:** Make one coherent change at a time. Use a focused coding-agent prompt only when useful.
6. **Run:** Start the relevant part of the application and execute the appropriate tests, lint and type checks.
7. **Review:** Inspect the diff, check error paths and compare behaviour with the source documents.
8. **Checkpoint:** Commit the verified work and update this plan.
9. **Continue:** Move to the next sub-phase only when the exit criteria are met.

### Rules for using a coding agent

- Never ask an agent to implement an entire milestone or the whole product in one prompt.
- Give it one bounded task with context, constraints, expected files/areas, tests and acceptance criteria.
- Ask it to inspect before editing; do not assume the planned file structure already exists.
- Require a summary of changed files, design choices, commands run, test results and unresolved issues.
- Review the actual diff; a confident agent summary is not proof of correctness.
- Do not accept generated code that you cannot explain at a high level.
- Do not allow an agent to silently change product rules, architecture, dependencies, provider choice or budget.
- If a task reveals a necessary change to a source document, pause and agree on the change before implementation.

### Definition of a verified sub-phase

A sub-phase is complete only when:
- Its intended behaviour is implemented.
- Relevant tests pass, or any blocked test is explicitly recorded with a reason.
- Type checking, linting and build checks relevant to the change pass.
- Important error and boundary cases have been considered.
- The running application has been manually checked where appropriate.
- The code diff has been reviewed.
- Documentation and progress checkboxes are updated.
- A Git checkpoint has been created.

### Suggested Git checkpoint strategy

Use small, descriptive commits after verified sub-phases. Examples:
- `chore: initialize client and server workspaces`
- `feat: add guest session creation`
- `feat: implement canvas brush and eraser`
- `test: cover round submission transitions`

Do not commit secrets, local environment files, generated build output or unreviewed agent changes. Use feature branches when a task is large enough to benefit from isolation; keep the workflow simple for small changes.

### Learning expectation

For each sub-phase, the explanation should cover:
- What problem this code solves.
- What each important library/API is doing.
- How data moves through the system.
- Why this approach fits the agreed architecture.
- What could go wrong and how we test it.

The goal is not to memorize every line of generated code. The goal is to understand the system well enough to explain, debug and extend it independently.

---

## 3. Phase dependency map

The milestones are executed in order because later systems depend on earlier ones.

| Order | Milestone | Depends on | Main integration boundary |
|---|---|---|---|
| 1 | M0 — Foundation | None | Client, server, shared contracts and database connect |
| 2 | M1 — Guest and private rooms | M0 | Authenticated guests can enter a server-managed room |
| 3 | M2 — Drawing engine | M0 | A standalone drawing engine produces deterministic drawing data |
| 4 | M3 — Realtime multiplayer | M1 and M2 | Authorized players can synchronize allowed room/drawing state |
| 5 | M4 — Match engine | M1 and M3 | Server controls the complete round and match lifecycle |
| 6 | M5 — AI judging | M2 and M4 | Secured drawing submissions are evaluated and recorded |
| 7 | M6 — Results and social experience | M1, M4 and M5 | Players complete, review and rematch a match |
| 8 | M7 — Demo, QA and launch | All previous milestones | A tested, deployable public V1 |

M1 and M2 may be developed as separate workstreams after M0, but each must pass its own exit gate before M3 integration. Do not start M3 by assuming either is complete.

---

## 4. Sub-phase execution map

The task checklists in the milestone sections below remain the detailed scope. Use this map to execute them in small, reviewable steps.

### M0 — Foundation sub-phases

| Sub-phase | Focus | Expected checkpoint | Status |
|---|---|---|---|
| M0.1 | Repository, Git and monorepo skeleton | Clean repository with agreed workspace layout | Complete |
| M0.2 | Package manager, scripts and TypeScript configuration | Client/server/shared workspaces type-check | Complete |
| M0.3 | React + Vite client shell | Client starts and renders a basic page | Complete |
| M0.4 | Express + Socket.IO server shell | Server starts and exposes health endpoint | Complete |
| M0.5 | Shared contracts and validation | Client and server import shared types/schemas | Complete |
| M0.6 | Environment configuration and secrets hygiene | Validated environment setup and `.env.example` | Complete |
| M0.7 | Prisma + Supabase PostgreSQL | Development database connection and first migration | Partial (offline schema/client/tests complete; live Supabase migration deferred to M1.1) |
| M0.8 | Test/lint/build baseline and README | Baseline checks run and setup is documented | Complete |

**M0 integration review:** Stages A (backend HTTP/CORS/Socket.IO), B (client API/Socket.IO helpers & unit tests), C (Playwright browser-to-backend `/health` & Socket.IO handshake via Vite proxy), and D1 (offline Prisma unit tests & server `SIGTERM` lifecycle test) are complete. Live PostgreSQL migration (`prisma migrate dev`) and `SELECT 1` verification are deferred to M1.1 before database-backed guest/room functionality.

### M1 — Guest identity, rooms and lobby sub-phases

| Sub-phase | Focus | Expected checkpoint |
|---|---|---|
| M1.1 | Guest identity and session lifecycle | Guest session can be created and restored |
| M1.2 | HTTP and socket authentication | Protected requests and sockets identify the guest |
| M1.3 | Room creation and room-code generation | Host can create a private room |
| M1.4 | Join requests and host approval | Second guest can request and receive approval |
| M1.5 | Room membership, host permissions and lifecycle | Room capacity, departure and expiry rules work |
| M1.6 | Lobby UI and settings | Both guests see synchronized lobby/settings |
| M1.7 | Ready state and chat | Ready rules and limited lobby chat work |
| M1.8 | Reports and lobby edge cases | Report flow, cooldown decision and edge cases are tested |

**M1 integration review:** Use two independent browser sessions. Create a room, join it, approve the request, change settings, ready/unready, exchange chat messages, refresh and test departure/expiry behaviour.

### M2 — Drawing engine sub-phases

| Sub-phase | Focus | Expected checkpoint |
|---|---|---|
| M2.1 | Canvas surface, logical dimensions and rendering | Canvas initializes and resizes without losing content |
| M2.2 | Pointer input and brush | Smooth local brush drawing works |
| M2.3 | Eraser, colour, size and opacity | Core brush controls work |
| M2.4 | Line, rectangle and circle tools | Required shape tools work |
| M2.5 | Undo, redo, clear and history limits | History restores exact previous states |
| M2.6 | Normalized coordinates and replay | Drawing can be replayed at another display size |
| M2.7 | Zoom, pan, touch and orientation changes | Desktop/mobile interaction works without data loss |
| M2.8 | Grid overlay and PNG export | Export contains artwork but not editor overlays |
| M2.9 | Canvas test pass and reusable API | Engine is ready for live match and demo integration |

**M2 integration review:** Exercise every tool, resize/rotate the viewport, test undo/redo and export, and confirm the engine can reconstruct the same drawing from its canonical data.

### M3 — Realtime multiplayer sub-phases

| Sub-phase | Focus | Expected checkpoint |
|---|---|---|
| M3.1 | Shared socket event contracts | Typed event names and runtime schemas are agreed |
| M3.2 | Socket authentication and room authorization | Only authenticated room members can act |
| M3.3 | Presence and lobby event synchronization | Player/host/settings/readiness updates synchronize |
| M3.4 | Chat and reaction events | Allowed social events synchronize and enforce limits |
| M3.5 | Drawing operation protocol | Operations are validated, sequenced and relayed |
| M3.6 | Batching, acknowledgements and snapshots | Drawing updates recover from missing operations |
| M3.7 | Reconnect and duplicate-tab handling | Player can reconnect to authorized current state |
| M3.8 | Failure, privacy and two-client tests | No premature drawing reveal; failure paths are safe |

**M3 integration review:** Run two browser contexts, synchronize lobby changes and drawing operations, deliberately disconnect one client, reconnect and verify that no opponent drawing is exposed early.

### M4 — Match engine sub-phases

| Sub-phase | Focus | Expected checkpoint |
|---|---|---|
| M4.1 | State model and transition rules | Allowed states/transitions are explicit and unit-tested |
| M4.2 | Ready validation and countdown | Server starts/cancels synchronized countdown correctly |
| M4.3 | Word selection and round setup | Both players receive the same server-selected word |
| M4.4 | Authoritative timer | Deadline is controlled by the server |
| M4.5 | Submission and canvas locking | Early/timeout submission is secure and idempotent |
| M4.6 | Reveal and evaluation handoff | Both secured drawings reveal together |
| M4.7 | Round result and cumulative score transitions | Scores are applied once and state advances correctly |
| M4.8 | Sudden Death and match completion | Ties continue until a decisive round |
| M4.9 | Disconnect, reconnect and interrupted-match recovery | Match follows documented grace/recovery rules |

**M4 integration review:** Complete a match using a deterministic test evaluator or controlled test result. Exercise early submissions, timeout, duplicate events, tie/Sudden Death, disconnect and reconnect. This test evaluator is for development/testing only; it must not become a live scoring fallback.

**Approved M4 design decisions (finalized for M4.1–M4.9):**
- **M4.3 Word repetition:** Words do not repeat within the same match (if an extended Sudden Death exhausts the difficulty pool, avoid repeating the immediately preceding word).
- **M4.4 / M4.5 Finalization window:** Server allows a 5-second post-expiry finalization window after `endsAt` before force-finalizing unsubmitted streams.
- **M4.6 Simultaneous reveal:** Server emits `round:reveal` with secured drawing operations/artifact references once both submissions are secured, prior to evaluation.
- **M4.7 Result duration:** `ROUND_RESULT` displays for 5 seconds (server-controlled) before advancing to the next countdown, Sudden Death, or match completion.
- **M4.9 Forfeit vs. interrupted:** Disconnect grace-period forfeit transitions to `MATCH_COMPLETED` with the remaining player as winner; `INTERRUPTED` is reserved for unrecoverable system failures without a valid winner.

### M5 — AI judging sub-phases

| Sub-phase | Focus | Expected checkpoint |
|---|---|---|
| M5.1 | Provider-independent judge contract | Game engine depends only on the judge interface |
| M5.2 | Provider/quota feasibility check | Current provider limits and cost are checked before use |
| M5.3 | Image preparation and provider adapter | Secured drawing can be sent server-side |
| M5.4 | Prompt and rubric implementation | Both drawings use the same rubric/model version |
| M5.5 | Structured response validation | Invalid/out-of-range responses are rejected |
| M5.6 | Retry, idempotency and persistence | Up to three attempts; scores applied exactly once |
| M5.7 | Failure and quota handling | State is preserved; no paid or fabricated fallback |
| M5.8 | Evaluation quality test set | Scoring behaviour and limitations are documented |

**M5 integration review:** Evaluate test drawings, verify blank drawings make no provider call, simulate malformed output/timeouts/quota exhaustion and ensure retries never double-award points.

### M6 — Results and social experience sub-phases

| Sub-phase | Focus | Expected checkpoint |
|---|---|---|
| M6.1 | Results experience and submission timeout fix | Server result is presented accurately; accepted early submissions never show "Drawing submission timed out." |
| M6.2 | Drawing downloads and share actions | PNG download and permitted sharing work |
| M6.3 | Reactions, rematch and in-match chat | Reactions sync; rematch requires mutual acceptance; collapsible `MatchChatPanel` works across match/results without obstructing drawing |
| M6.4 | Return-to-lobby, active-game leave/forfeit and cleanup | Timed return, explicit `LeaveGameDialog` active-match forfeit/leave, and room cleanup work |
| M6.5 | Theme, audio and preferences | Preferences work and persist as specified |
| M6.6 | How to Play and accessibility pass | Help and accessibility requirements are met |
| M6.7 | Profile editing, session restoration UX, next-round countdown and match UX polish | `ProfileEditor`, non-disruptive session restoration, dedicated `NextRoundCountdown` screen, and cohesive responsive flow work |

**M6 integration review:** Finish a real two-player match, inspect both results, verify early submission ack/event ordering, download both drawings, use in-match chat/reactions, test active-game leave/forfeit, rematch, decline a rematch, edit profile, verify smooth session restoration and next-round countdown, and verify return/cleanup behaviour.

### M7 — Demo, quality assurance and launch sub-phases

| Sub-phase | Focus | Expected checkpoint |
|---|---|---|
| M7.1 | Simulated demo opponent and evaluation | Demo is playable and clearly labelled |
| M7.2 | Full end-to-end regression | Critical player journeys pass in two contexts |
| M7.3 | Security, privacy and failure testing | No known release-blocking issue remains |
| M7.4 | Responsive and cross-browser testing | Supported device/browser checks are recorded |
| M7.5 | External user testing and fixes | Feedback is collected and prioritized |
| M7.6 | Provider and deployment verification | Hosting, WebSockets, database and AI limits verified |
| M7.7 | Production release and smoke tests | Public deployment completes a full match |
| M7.8 | README, demo video and portfolio presentation | Project can be understood and tried by outsiders |

**M7 release review:** Use the release gate in the M7 section. Do not declare launch readiness based only on a successful local development run.

---

## 5. Required sub-phase planning note

Before starting each sub-phase, create a short task brief in the conversation or project issue. It should include:

- **Outcome:** what should work when finished.
- **Why:** which product requirement or game rule it satisfies.
- **Concepts to learn:** APIs, patterns and terminology.
- **Relevant documents/skills:** exact files to read.
- **Likely code areas:** inspect existing files first; do not assume paths.
- **Implementation steps:** small ordered changes.
- **Tests:** unit, integration, browser/manual checks as appropriate.
- **Acceptance criteria:** observable pass/fail conditions.
- **Risks/open decisions:** anything that needs user approval.

Do not create a separate Markdown file for every tiny task. Use issues or this plan's checklists unless a sub-phase genuinely needs a lasting design/decision document.

---

## 6. V1 milestones

| Milestone | Outcome | Exit condition |
|---|---|---|
| M0 — Project foundation | Repository and development environment work | Client, server and shared package run; lint/typecheck/test baseline exists |
| M1 — Guest and private rooms | Two guests can create and join a private room | Room flow, host approval and lobby rules work |
| M2 — Drawing engine | A player can create and edit a drawing | Required tools, history, responsive canvas and export work |
| M3 — Realtime multiplayer | Two players see synchronized lobby and drawing state | Socket authorization, event validation and drawing sync pass tests |
| M4 — Match engine | A complete match runs without AI dependency | State machine, countdowns, timers, submissions and score flow work |
| M5 — AI judging | Submitted drawings are evaluated and scores safely recorded | Rubric, schema validation, retries and quota failure handling work |
| M6 — Results and social experience | Players can finish, react, download, rematch and report | V1 results and room interaction rules work |
| M7 — Demo, quality and launch | Public V1 is ready for external users | E2E, security, responsive, failure and deployment checks pass |

Milestones can overlap where dependencies permit, but do not skip their exit conditions.

---

## 7. M0 — Project foundation

### Tasks

- [x] Create the Git repository and monorepo directory structure from `ARCHITECTURE.md`.
- [x] Set up TypeScript for client, server and shared code.
- [x] Configure package management and workspace scripts.
- [x] Create the Vite React client.
- [x] Create the Express server and attach the Socket.IO server to the same HTTP server.
- [x] Create the shared package for types, Zod schemas, event names and constants.
- [x] Configure formatting, linting and type checking.
- [x] Configure Vitest for unit tests and Playwright for browser tests.
- [x] Add environment-variable loading and validation.
- [ ] Connect Prisma to a Supabase PostgreSQL development database *(deferred to M1.1; lazy `getPrismaClient()` and offline mocked unit tests are complete)*.
- [ ] Create the initial Prisma schema and migration workflow *(schema, `prisma.config.ts`, `db:validate`, and `db:generate` are complete; running the first live `prisma migrate dev` migration against Supabase is deferred to M1.1)*.
- [x] Add `.env.example`; ensure secrets and real `.env` files are ignored by Git.
- [x] Add basic health/status endpoints for deployment diagnostics.
- [x] Document local setup in `README.md`.

### Acceptance criteria

- [x] Client and server start locally.
- [x] Client can reach the backend health endpoint (verified via Vitest + Playwright through Vite proxy).
- [x] Socket.IO client can connect to the backend (verified via Playwright Chromium handshake through Vite proxy).
- [ ] Prisma can connect to the development database and apply a migration *(deferred to M1.1 before database-backed guest/room functionality; offline `prisma validate`, `prisma generate`, and mocked `prisma.test.ts` pass)*.
- [x] Shared types and schemas can be imported by both client and server.
- [x] Type checking and baseline tests run successfully.
- [x] No secrets are committed.

### Verification status (M0 Integration Review)

- **Completed offline verification (Stages A, B, C, D1):**
  - Stage A: Express `CLIENT_ORIGIN` CORS, `Vary: Origin`, `healthResponseSchema` validation, typed Socket.IO server, and `server/tests/health.test.ts`.
  - Stage B: Client `fetchHealth()`, `createClientSocket()`, Vite `/health` and `/socket.io` proxies, and `client/tests/api.test.ts` + `client/tests/socket.test.ts`.
  - Stage C: Playwright Chromium browser-to-backend `/health` and Socket.IO connect/disconnect handshake (`tests/e2e/connectivity.spec.ts`).
  - Stage D1: Offline mocked `getPrismaClient()` / `disconnectPrisma()` tests (`server/tests/prisma.test.ts`) and built server startup + `/health` + `SIGTERM` exit-0 test without DB credentials (`server/tests/lifecycle.test.ts`).
- **Deferred to M1.1 (requires Supabase dev credentials):**
  - Live PostgreSQL connection, initial `prisma migrate dev` migration, and live `SELECT 1` verification.

---

## 8. M1 — Guest identity, rooms and lobby

### Guest identity

- [ ] Build the username and preset-avatar entry flow.
- [ ] Enforce username length of 3–16 characters and allowed characters: letters, numbers and underscores.
- [ ] Enforce case-insensitive username uniqueness within a room while preserving display casing.
- [ ] Allow username edits only in the lobby.
- [ ] Persist username/avatar as a same-device convenience where browser storage is available.
- [ ] Generate a server-side guest identity and secure session token.
- [ ] Store only a token hash in the database.
- [ ] Authenticate HTTP and Socket.IO requests using the guest session.

### Room lifecycle

- [ ] Implement room creation and six-character room codes.
- [ ] Exclude visually ambiguous `O`, `0`, `I` and `1` from generated codes.
- [ ] Enforce uniqueness among active room codes.
- [ ] Implement invite links and room-code joining.
- [ ] Implement host approval for join requests and the 30-second request expiry.
- [ ] Implement room-code regeneration and invalidate the old code immediately.
- [ ] Prevent new players from joining during an active match.
- [ ] Implement host kick and confirmed manual host transfer in the lobby.
- [ ] Implement host transfer when the host leaves or disconnects, following `GAME_RULES.md`.
- [ ] Implement 15-minute lobby inactivity expiry and room cleanup.
- [ ] Implement room closure when both players leave.
- [ ] Implement the pre-match 30-second disconnect grace period and slot replacement rule.
- [ ] Confirm the proposed two-minute cooldown after a rejected join request before implementing it.

### Lobby

- [ ] Build lobby UI for two players, room code, invite link and host settings.
- [ ] Implement difficulty (Easy/Medium/Hard), regular rounds (3/5) and timer (30–300 seconds).
- [ ] Implement Ready/Not Ready behaviour.
- [ ] Changing settings after both players are Ready resets both Ready states.
- [ ] Implement lobby text chat with a 200-character limit and one message per player every three seconds.
- [ ] Implement message reporting with required reason and surrounding message context.
- [ ] Retain reports for 30 days and prevent duplicate reports against the same message.
- [ ] Implement in-round preset messages only; no free-text in-round chat.

### Acceptance criteria

- Two independent browser sessions can create and join a private room.
- Invalid, expired and already-active room codes are rejected with clear errors.
- Host-only operations are enforced by the backend.
- Lobby timers and join-request expiry are server-controlled.
- Room and membership rules match `GAME_RULES.md`.
- Guest refresh restores the guest session where browser storage/cookies remain available.

---

## 9. M2 — Drawing engine

### Canvas foundation

- [ ] Build the drawing engine independently from React components.
- [ ] Implement a responsive white 4:3 drawing surface.
- [ ] Validate the proposed 1200 × 900 logical resolution during implementation; document any change.
- [ ] Keep drawing coordinates independent of rendered canvas dimensions.
- [ ] Implement normalized coordinate conversion.
- [ ] Implement resize and orientation-change handling without losing drawing state.
- [ ] Implement zoom and pan.
- [ ] Add optional grid rendering that is excluded from exported images and AI evaluation.

### Required tools

- [ ] Brush.
- [ ] Eraser.
- [ ] Colour picker.
- [ ] Brush-size control.
- [ ] Opacity control from 0–100%, default 100%.
- [ ] Solid, soft/airbrush and dashed brush variants.
- [ ] Line tool.
- [ ] Rectangle tool with outline/fill/both and independent thickness.
- [ ] Circle tool with outline/fill/both and independent thickness.
- [ ] Clear canvas with confirmation.
- [ ] Undo and redo for strokes, erasing, shapes and clear actions.
- [ ] Sensible history memory limit.
- [ ] Keyboard shortcuts: Ctrl+Z, Ctrl+Y, E, B, [ and ].
- [ ] Prevent shortcuts from hijacking normal text-input behaviour.

### Device support

- [ ] Desktop mouse input.
- [ ] Mobile/tablet touch input.
- [ ] One-finger draw and two-finger zoom/pan.
- [ ] Portrait and landscape layouts.
- [ ] Rotation during a round must preserve drawing state.
- [ ] No image upload, clipboard paste, internal copy/paste or selection tool.

### Export

- [ ] Export the drawing as PNG.
- [ ] Exclude the optional grid and UI overlays from the export.
- [ ] Ensure exported image uses the logical drawing dimensions.

### Acceptance criteria

- All required drawing tools work with mouse and touch as applicable.
- Undo/redo restores the expected previous canvas state.
- Clear can be undone.
- Resize and rotation do not distort or erase the logical drawing.
- Exported PNG contains only the drawing surface, without grid or interface overlays.
- Drawing engine can be reused by live match and demo mode.

---

## 10. M3 — Realtime multiplayer and drawing synchronization

### Socket foundation

- [x] Authenticate Socket.IO connections using guest sessions.
- [x] Join/leave Socket.IO rooms only after backend authorization.
- [x] Define shared, typed event names and Zod payload schemas.
- [ ] Add acknowledgements or explicit error events for client commands.
- [] Validate room membership, player role and game state for every event.
- [ ] Add rate and payload limits.

### Lobby and presence

- [x] Synchronize player join/leave and ready status.
- [x] Synchronize host/settings changes.
- [x] Synchronize chat and preset messages.
- [x] Synchronize reactions on the results/reveal experience.
- [ ] Handle temporary disconnects and reconnects.
- [ ] Handle duplicate tabs by reconnecting to the existing session or showing a clear warning.

### Drawing synchronization

- [ ] Define versioned drawing operation schemas for all supported tools.
- [ ] Batch pointer samples before sending drawing events.
- [ ] Render local operations immediately.
- [ ] Validate and relay accepted operations through the backend.
- [x] Use monotonically increasing operation sequence numbers.
- [ ] Detect missing/duplicate operations.
- [ ] Synchronize drawing state at least every 10 seconds.
- [ ] Retry failed synchronization while retaining the local drawing.
- [ ] Create periodic server-side snapshots/checkpoints.
- [ ] Implement snapshot plus subsequent-operation recovery on reconnect.
- [ ] At timer expiry, make the canvas read-only and flush pending operations for up to five seconds.
- [ ] If synchronization still fails, submit the latest local drawing as allowed by the game rules.
- [x] Enforce payload, point-count, brush-size and image-dimension limits.

### Acceptance criteria

- Two browser contexts see the same accepted drawing operations.
- Players cannot see the opponent's drawing during an active round.
- Duplicate or out-of-order operations are handled safely.
- Reconnecting restores the latest available drawing state.
- Unauthorized sockets cannot send room or drawing events.
- A failed synchronization does not silently discard the local drawing.

---

## 11. M4 — Server-authoritative match engine

- [ ] Implement explicit game states and allowed transitions.
- [ ] Implement host start validation and both-player Ready requirement.
- [x] Implement synchronized five-second countdowns *(server-side M4.2 complete)*.
- [x] Cancel countdown and reset both Ready states if either player becomes Not Ready *(server-side M4.2 complete)*.
- [x] Implement difficulty-based word selection from predefined pools *(server-side M4.3 complete)*.
- [ ] Ensure both players receive the same word and it remains visible throughout the round *(server-side M4.3 delivery via `game:started` complete; client UI display deferred)*.
- [x] Prevent skipping, rerolling or changing the word *(enforced server-side in M4.3)*.
- [x] Implement server-controlled round timer (30–300 seconds) *(server-side M4.4 complete; client display and M4.5 submission/locking deferred)*.
- [ ] Implement regular match length of three or five rounds.
- [x] Implement early submission and lock the submitting player's canvas *(M4.5 complete)*.
- [x] If both submit early, move to reveal/evaluation immediately *(M4.5 transitions to `EVALUATING` and emits `round:ended`; M4.6 reveal deferred)*.
- [x] On timer expiry, automatically submit any unsubmitted drawing *(M4.5 5-second post-expiry finalization window complete)*.
- [x] Reveal both drawings simultaneously after both drawings are secured *(M4.6 `round:reveal` + authorized artifact retrieval + M5 handoff boundary complete)*.
- [x] Implement cumulative score tracking *(M4.7 `MatchResultService` + `ROUND_RESULT` + durable `Evaluation` idempotency complete)*.
- [x] Implement Sudden Death until one player scores higher in a Sudden Death round *(M4.8 `MatchProgressionService` 5s result timer, next-round countdown, Sudden Death, and `MATCH_COMPLETED` complete)*.
- [x] Implement 30-second disconnect grace period during a match; timer continues *(M4.9 `RoomLifecycleManager` + `MatchRecoveryService` complete)*.
- [x] Implement forfeit after grace-period expiry *(M4.9 `forfeitOnGraceExpiry` complete)*.
- [x] Implement browser refresh reconnection without resetting timer or losing a submitted drawing *(M4.9 `/api/rooms/:roomId/recovery` + `MatchRecoveryCoordinator` complete)*.
- [x] Persist critical state transitions and submissions for recovery *(M4.9 `recoverActiveMatchesOnStartup` complete)*.

### Acceptance criteria

- Invalid game-state transitions are rejected.
- Client timer values cannot change the official deadline.
- Players cannot submit after the round closes.
- A player can submit only once per round.
- A match cannot declare a winner before required evaluations are complete.
- Cumulative scoring and Sudden Death follow `GAME_RULES.md`.
- Disconnect and refresh behaviour follows the documented grace-period rules.

---

## 12. M5 — AI judging

### Evaluation service

- [x] Implement a provider-independent `DrawingJudge` contract (`server/src/modules/ai-judge/judge.contract.ts`) with one-way match-engine dependency *(M5.1 complete, commit `1437753`)*.
- [~] **M5.2 Provider & quota feasibility check (NVIDIA Nemotron 3.5 Super VL):**
  - **Selected provider & model:** NVIDIA, `nvidia/nemotron-3.5-super-vl-120b-a12b`, official base URL `https://integrate.api.nvidia.com/v1`, endpoint `POST /chat/completions` (OpenAI-compatible), Bearer auth via server-only `NVIDIA_API_KEY` (`AI_PROVIDER=nvidia`, `AI_MODEL=nvidia/nemotron-3.5-super-vl-120b-a12b`).
  - **Verified capabilities (via `build.nvidia.com` / `docs.api.nvidia.com`):** Supports multimodal text + `image_url` (including base64 data URI) and OpenAI-compatible `response_format: { type: "json_schema", json_schema: { strict: true, ... } }`. Recommended vision sampling: `temperature: 0.6`, `top_p: 0.95`. Note: Nemotron 3.5 Super VL is a reasoning-capable VLM (`chat_template_kwargs.enable_thinking`); M5.3 smoke testing must verify `enable_thinking: false` behaviour with `json_schema`.
  - **Trial limits & unknowns:** Free developer access at `integrate.api.nvidia.com` is governed by the **NVIDIA API Trial Terms of Service**. Soft/hard rate limits around ~40 RPM are commonly cited, with no manual free-tier quota increase and HTTP `429` on exhaustion; NVIDIA does not publish guaranteed per-model RPM, daily token quotas, or concurrency SLAs for the trial endpoint. Local live smoke test was **not run** (`NVIDIA_API_KEY` not yet configured; scheduled for M5.3).
  - **Trial vs. production & pricing:** NVIDIA Trial Terms explicitly state trial access is for evaluation/testing/POCs only and **prohibit production use** of the trial API service or generated content. NVIDIA does not publish a direct pay-as-you-go hosted token price for `integrate.api.nvidia.com` (partner-hosted "Deploy" options use third-party partner pricing, and self-hosted NIM requires NVIDIA AI Enterprise + GPU hosting).
  - **Per-match usage estimate (labeled estimate):** 3-round match = up to 6 evaluations (5-round = up to 10; Sudden Death = +2/round; max 3 attempts/drawing = up to 18–30 calls worst case; blank drawings = 0 calls). Estimated ~800–2,000 input tokens + ~50–150 output tokens per non-blank evaluation (~5k–12k input + ~300–900 output tokens per 3-round match without retries).
  - **Budget conclusion (₹100–₹200):** ₹0 for M5.3–M5.8 development/prototyping on the NVIDIA trial endpoint (subject to trial availability); **unresolved / cannot yet be verified for public production launch** because NVIDIA trial terms prohibit production use and no direct NVIDIA pay-as-you-go hosted pricing is published. Before M7.6 launch, confirm either a pay-as-you-go `AI_PROVIDER` within ₹100–₹200 or a paid deployment arrangement.
- [x] Implement the initial NVIDIA (`nvidia.provider.ts`) adapter, server-side PNG image preparation (`image-preparation.ts`), and `AI_PROVIDER` factory/startup config validation (`provider.factory.ts`, `env.ts`) *(M5.3A live smoke test passed `200 OK` + M5.3B unit tests complete; retries/persistence/live match orchestration deferred to M5.4–M5.7)*.
- [x] Keep the API key on the backend *(validated via `env.ts` + sanitized error mapping in `nvidia.provider.ts`)*.
- [x] Prepare a fixed prompt and scoring rubric *(M5.4 `judge.prompt.ts`, `JUDGE_PROMPT_VERSION = 'v1'`: fixed 40/30/15/15 rubric, difficulty-aware expectations without bonuses/penalties, semantic fairness, and adversarial image-text protections; live evaluation quality benchmarking deferred to M5.8)*.
- [x] Send the target word, difficulty and secured drawing image *(canonical `DrawingOperation[]` rasterized via `prepareDrawingImage` into `800×600` PNG data URI)*.
- [x] Skip the AI call for a blank drawing and assign zero *(implemented in `NvidiaDrawingJudgeProvider`)*.
- [x] Evaluate unrelated drawings; do not automatically skip them *(all non-blank drawings evaluated against the fixed rubric in `judge.prompt.ts` / `nvidia.provider.ts`)*.
- [x] Require structured output and validate it using Zod *(strict `judgeStructuredOutputSchema` and response envelope validation in `server/src/modules/ai-judge/judge.schema.ts`)*.
- [x] Enforce category ranges and total score bounds server-side *(integer component bounds, exact component sum check, and `JudgeProviderError` failure classification in `judge.schema.ts` / `nvidia.provider.ts`, verified in `server/tests/judgeValidation.test.ts`)*.
- [~] **M5.6A Evaluation lifecycle, idempotency & persistence design** *(revised design complete; implementation pending in M5.6B–M5.6E)*:
  - **Lifecycle & boundary:** `DrawingJudge` adds per-submission `evaluateSubmission(...)` alongside `evaluateRound(...)`; an evaluation orchestrator creates/claims per-player `Evaluation` rows (`PENDING` → `PROCESSING` with `attemptToken` + `leaseExpiresAt`) in short DB transactions, runs image prep + provider calls *outside* any DB transaction, persists each player's validated `Evaluation` (`SUCCEEDED` / `FAILED`) independently, and calls `MatchResultService.applyEvaluatedResult()` only when both are `SUCCEEDED`.
  - **Score-application idempotency:** `MatchResultService.applyEvaluatedResult()` must distinguish evaluation completion from score application using `Match.status` (`EVALUATING` = not yet applied; `ROUND_RESULT` / post-result = already applied), rather than treating `Evaluation.status === 'SUCCEEDED'` alone as already applied. Cumulative score increments and `EVALUATING → ROUND_RESULT` happen in one atomic DB transaction.
  - **Artifact & reveal durability (V1):** Persist canonical visible `DrawingOperation[]` (capped at `MAX_DRAWING_SNAPSHOT_BYTES` = 512 KiB) as PostgreSQL `Json` (`JSONB`) on `DrawingSubmission` and persist `Round.revealedAt`, removing reliance on in-memory maps across restarts.
  - **Schema additions (proposed):** Extend `Evaluation` with `failureCategory`, `isRetryable`, `attemptToken`, `processingStartedAt`, `leaseExpiresAt`, `lastAttemptAt`, and `manualRetryBatchesUsed` (preserving cumulative `attempts` audit count).
  - **Retry & concurrency:** Max 3 automatic attempts for `TIMEOUT`, `NETWORK_FAILURE`, `RATE_LIMITED` (longer backoff), `PROVIDER_UNAVAILABLE`, `INCOMPLETE_RESPONSE`; max 1 retry for `PARSE_FAILURE`; non-retryable for `SCHEMA_VALIDATION_FAILURE`, `SCORE_VALIDATION_FAILURE`, `AUTH_FAILURE`, `INVALID_RESPONSE`, `PROVIDER_REFUSAL`; max 1 additional manual retry batch per submission after automatic exhaustion. Distinguish in-process concurrency semaphore from RPM rate limiting.
- [ ] Use the same model and rubric version for both players in a match.
- [ ] Persist model ID, rubric version, evaluation status and score.
- [ ] Prevent duplicate evaluation and duplicate score awards.
- [ ] Implement up to three total attempts.
- [ ] Preserve both drawings and match state if all attempts fail.
- [ ] Allow later retry without creating duplicate score awards.
- [ ] Add a small in-process queue and limited concurrency.
- [ ] Handle provider timeout, quota exhaustion and malformed output.
- [ ] Do not silently switch to a paid model or alternate scoring method.

### Scoring rubric

| Criterion | Maximum |
|---|---:|
| Recognizability | 40 |
| Key visual features | 30 |
| Relevance | 15 |
| Completeness | 15 |
| **Total** | **100** |

Only the final score is shown to players during live matches; do not expose the category breakdown.

### Evaluation quality test set

- [ ] Assemble a labelled set of sample drawings covering obvious, simple, poor-but-recognizable, incorrect, unrelated, ambiguous and blank drawings.
- [ ] Test the same rubric across the sample set.
- [ ] Review scoring consistency and failure cases before public launch.
- [ ] Record limitations; do not claim judging is fair or accurate without test evidence.

### Acceptance criteria

- Valid non-blank drawings are evaluated using the fixed rubric.
- Blank drawings receive zero without an AI call.
- Invalid model output cannot become an official score.
- Both players are treated using the same rubric and model version.
- Provider failure preserves submissions and match state.
- Free-tier quota exhaustion does not trigger unexpected paid usage.

---

## 13. M6 — Results, rematch and social experience

### M6.1 — Results experience and submission timeout fix

- [x] Build results screen with both drawings, round scores, cumulative totals and winner.
- [x] Show only final AI scores, not category breakdowns.
- [x] Fix the submission timeout bug: ensure an accepted early submission never displays `"Drawing submission timed out."` by reconciling `round:submit` acknowledgements, `ROUND_SUBMITTED`, `ROUND_ENDED`, and `ActiveMatchScreen` error/timer state while preserving the server's 5-second finalization window and authoritative deadline.

### M6.2 — Drawing downloads and share actions

- [x] Allow both players to download either drawing as PNG.
- [x] Implement share actions with a preset message containing the website link.
- [x] Offer branded and clean drawing-share image options where supported.
- [x] Add the final production domain to share content once available.

### M6.3 — Reactions, rematch and in-match chat

- [x] Implement real-time emoji reactions on revealed drawings/results.
- [x] Implement Play Again and Return to Lobby.
- [x] Require both players to accept a rematch within 30 seconds.
- [x] If declined or unanswered, return both players to the lobby.
- [x] Reuse settings, select fresh words and reset scores for a rematch.
- [x] Implement a modular, collapsible, responsive `MatchChatPanel` during active matches and results, reusing existing M3.4 chat contracts/services, authorization, rate limits, and chat moderation/reporting without obstructing drawing (preset messages during active rounds/Sudden Death; full text chat in results/completed states).

### M6.4 — Return-to-lobby, active-game leave/forfeit and cleanup

- [x] Implement the five-minute results/lobby return behaviour from `GAME_RULES.md`.
- [ ] Add an explicit Leave Game action during an active match with a modular `LeaveGameDialog` confirmation component (independent of match/forfeit business logic).
- [ ] Update server-side `leaveRoom` / match-forfeit handling so leaving during an active match (`ROUND_ACTIVE`, `EVALUATING`, `ROUND_RESULT`, `SUDDEN_DEATH`) triggers proper forfeit/outcome persistence, cancels active timers, notifies the opponent, and cleans up client state instead of a client-only socket disconnect.
- [x] Implement room-session chat reporting and report retention.
- [x] Implement room expiry cleanup and temporary data deletion.

### M6.5 — Theme, audio and preferences

- [x] Follow system dark/light theme by default.
- [x] Allow manual theme override and restore-to-system option.
- [x] Persist theme preference on the same device.
- [x] Add separate music and sound-effect mute/volume controls.
- [x] Add one default arcade-style background music track.
- [x] Add sound effects for key gameplay events.

### M6.6 — How to Play and accessibility pass

- [x] Add on-demand How to Play; do not launch an automatic tutorial.
- [x] Implement readable text, sufficient contrast, colourblind-friendly palettes, adjustable text size, visible focus, keyboard-accessible controls and reduced-motion support.

### M6.7 — Profile editing, session restoration UX, next-round countdown and match UX polish

- [x] Add a modular `ProfileEditor` component (separate from initial `GuestEntryForm`) backed by an authenticated guest profile update endpoint to edit display name and avatar, persist updates, and synchronize identity wherever the player is displayed (room state, player cards, chat).
- [x] Improve initial session restoration UX (`App.tsx` / `appScreen.ts`) to avoid showing a disruptive `"Restoring guest session…"` blocking screen on normal visits while preserving M4.9 recovery and reconnect behaviour.
- [x] Replace the confusing transition back to `LOBBY` during between-round `COUNTDOWN` (`appScreen.ts` / `ActiveMatchScreen.tsx`) with a dedicated, modular `NextRoundCountdown` component (independent of match state-transition logic) using the existing server-authoritative 5-second progression.
- [x] Polish end-to-end match flow responsiveness and visual coherence without coupling UI appearance to backend behaviour (preparing for M7 visual redesign).

### Acceptance criteria

- Results accurately reflect server-calculated scores.
- Accepted early submissions never display a false `"Drawing submission timed out."` error.
- Downloads are valid PNG files.
- Reactions and in-match chat/reporting work across both players without obstructing drawing.
- Active-match Leave Game forfeits cleanly on the server, notifies the opponent, and resets client state.
- Rematch rules and timeout behaviour match `GAME_RULES.md`.
- Profile edits persist and propagate across active UI views; normal visits avoid disruptive restoration screens; between-round countdowns render a dedicated `NextRoundCountdown` view instead of flashing back to the lobby.
- Preferences persist on the same device where browser storage is available.
- Help is accessible on demand and no automatic tutorial interrupts the player.

---

## 14. M7 — Demo, quality assurance and launch

### Demo mode

- [x] Use the actual drawing engine.
- [x] Simulate the opponent and AI evaluation; do not make real AI API calls.
- [x] Keep demo sessions entirely separate from live multiplayer/Socket.IO sessions.
- [x] Disclose the simulated experience before starting and show a visible DEMO MODE label.
- [x] Use a random word from the word pool and the configured timer behaviour.
- [x] Do not allow demo results to be downloaded or shared.
- [x] Make Play Again start a fresh demo.
- [x] Do not save demo progress.

### Quality assurance

- [x] Unit tests for game state transitions, scoring, permissions, drawing operations and validation.
- [x] Integration tests for room lifecycle, database transactions, submission idempotency and AI failure handling.
- [x] Playwright tests using two independent browser contexts for a full match.
- [x] Test disconnect, reconnect, refresh, duplicate tabs and room expiry.
- [x] Test AI quota exhaustion, timeout, invalid output and retry limit.
- [x] Test desktop, mobile and tablet layouts in portrait and landscape.
- [ ] Test modern stable Chrome, Edge, Firefox and Safari where available.
- [x] Run security checks for session handling, authorization, input validation, rate limiting and secret exposure.
- [x] Run realistic multiplayer/load checks and document the tested limits.
- [x] Verify privacy-conscious logs and temporary-data cleanup.
- [ ] Conduct external user testing with people unfamiliar with the project.

### Deployment and launch

- [ ] Select providers only after verifying current free-tier limits, payment requirements, inactivity rules, storage and retention.
- [ ] Configure separate environment settings for local, staging and production.
- [ ] Configure production secrets outside source control.
- [ ] Deploy frontend and a persistent Node.js backend that supports WebSockets.
- [ ] Configure database migrations and backup/recovery expectations.
- [x] Verify health checks, logs and error reporting.
- [x] Verify domain, invite links and share URLs.
- [x] Publish README setup instructions and known limitations. *(Updated `README.md`, `docs/ARCHITECTURE.md`, `docs/TESTING_AND_VERIFICATION_REPORT.md`, and `docs/PORTFOLIO.md` in M7.8.)*
- [ ] Record a demo video and prepare a guided recruiter/demo flow. *(M7.8 created `docs/DEMO_VIDEO_PLAN.md`, `docs/PORTFOLIO.md`, and `README.md` screenshot placeholders; actual video recording and screenshot capture remain pending.)*
- [ ] Verify that the public application can complete a full match from room creation through results. *(M7.7 smoke test on Vercel Functions reached Round 1 reveal on Context B, but Context A missed `round:reveal` and AI judging stalled >45s due to Vercel serverless + in-memory Socket.IO limitations; see `docs/M7_7_PRODUCTION_SMOKE_REPORT.md`.)*

### Release gate

Do not call V1 ready until:

- P0 product requirements are implemented or explicitly documented as deferred.
- A complete two-player match has passed end-to-end testing.
- Reconnection and AI failure paths have been tested.
- No known release-blocking security or data-loss defects remain.
- External users can create/join a room and complete a match without developer assistance.
- Deployment limitations and free-tier risks are documented honestly.

---

## 15. Cross-cutting engineering checklist

Apply these throughout implementation:

- [ ] TypeScript strictness and shared types are consistent across client/server.
- [ ] Validate all external input at system boundaries.
- [ ] Keep game rules in backend services, not socket handlers or UI components.
- [ ] Make critical operations idempotent.
- [ ] Use database constraints and transactions where needed.
- [ ] Avoid logging session tokens, private report content or unnecessary drawing/chat data.
- [ ] Do not put secrets in frontend bundles.
- [ ] Provide understandable loading, empty, error, retry and disconnected states.
- [ ] Keep accessibility and responsive behaviour in each feature, not as a final-only task.
- [ ] Update `DESIGN.md` when an approved visual-system decision changes.
- [ ] Update `SKILLS.md` or the relevant `skills/*/SKILL.md` when a reusable project-specific workflow changes.
- [ ] Update documentation when architecture or product behaviour changes.
- [ ] Add tests alongside features rather than postponing all testing until launch.

## 16. Decisions to confirm during implementation

The source documents intentionally leave these points open or provisional:

1. Validate the proposed 1200 × 900 logical canvas resolution.
2. Confirm whether the proposed two-minute rejected-join cooldown is implemented.
3. Select hosting providers after checking current free-tier terms and persistent WebSocket support.
4. **Initial AI provider & production arrangement:** Initial dev/prototype provider selected as NVIDIA (`nvidia/nemotron-3.5-super-vl-120b-a12b` at `https://integrate.api.nvidia.com/v1`), superseding Gemini; live M5.3 smoke test (`enable_thinking: false` + `json_schema`) and production hosting/pay-as-you-go provider decision for the ₹100–₹200 launch budget remain open before M7.6.
5. Establish measurable performance targets after a working baseline exists.
6. Define analytics events and retention before enabling analytics.
7. Define operational log retention.
8. Finalize canvas workspace preference UI without changing fair drawing conditions.
9. Add the production domain to invitation and share links.
10. Finalize demo defaults using live timer behaviour.

Do not invent answers to these decisions. Record the selected option and rationale when confirmed.

---

## 17. Progress tracking

Use the checkboxes in this document to track implementation. A checkbox should be marked complete only when the feature is implemented and its relevant acceptance criteria have been verified.

For each completed sub-phase and milestone, record:

- What was implemented.
- Tests executed and their results.
- Known limitations or bugs.
- Any deviation from `PRD.md`, `GAME_RULES.md` or `ARCHITECTURE.md`.
- Follow-up tasks.

**Definition of done:** implemented, tested at the appropriate level, reviewed against the source requirements, documented where necessary, verified in the running application and committed as a clear Git checkpoint.

**Progress status rule:** Keep a task unchecked until its acceptance criteria have been verified. If a task is partially complete, blocked or only manually inspected, record that status explicitly rather than marking it complete.

---

## 18. UI Redesign — Stitch Concept B (`redesign/stitch-concept-b`)

- [x] **D1 — Stitch Design Audit:** Audited all 4 Concept B Stitch exports and existing React screens; documented tokens, 8 mascot mappings, hero illustration, and component roadmap in `docs/STITCH_DESIGN_INTEGRATION.md`.
- [x] **D2 — Design System Foundation:** Implemented Light & Dark Creative Studio CSS tokens (`client/src/index.css`), Google Fonts (`Boogaloo`, `Capriola`, `Sometype Mono` in `client/index.html`), `.sketch-grid` & `.paper-shadow*` primitives, `mascotAssets.ts` / `avatarDisplay.ts` 8-mascot mapping, reusable UI primitives (`StudioShell`, `PaperCard`, `StudioButton`, `StickerBadge`, `MascotAvatar`, `StudioModal`), `DESIGN.md` §12, and `client/tests/designSystemD2.test.ts` (4 tests passed; full Vitest 84 files / 495 tests passed, 2 skipped).
- [x] **D3 — Landing, Guest Entry & Room Entry:** Redesigned Landing hero (`App.tsx`, `heroAssets.ts`), `GuestEntryForm.tsx` (8-mascot picker), `RoomEntryPanel.tsx` (`Sometype Mono` room code, Create/Join cards), `SettingsModal.tsx`, and `HowToPlayModal.tsx` with Concept B tokens and Dark Studio inner-surface refinements (`--studio-control-surface`). Verified in browser across `1440×900`, `768×1024`, `375×812`, `320×568` in Light & Dark themes; Vitest 84 files / 495 tests passed (2 skipped), typecheck, eslint, and build passed.
- [x] **D4.1 — Multiplayer Lobby Redesign:** Redesigned `LobbyScreen.tsx`, `PlayerSlotCard.tsx`, `RoomSettingsForm.tsx`, `LobbyChatPanel.tsx`, and `ProfileEditor.tsx` (plus `App.tsx` `StudioShell` wiring) matching Stitch Concept B Lobby (`concept_b_multiplayer_lobby/code.html`), preserving all game-rule settings (`Easy`/`Medium`/`Hard`, `3`/`5` rounds, `30–300s` slider), join approvals, chat reporting, host transfer/kick, Ready Up, Start Match, and 8-mascot profile editing. Verified with two isolated browser contexts (`Maya_Draws` + `LeoSketch`, room `BEPPMV`) across `1440×900`, `768×1024`, `375×812`, `320×568` in Light & Dark themes; Vitest 84 files / 495 tests passed (2 skipped), typecheck, eslint, and build passed.
- [ ] **D4.1b — Multiplayer Lobby Layout, Spacing & Iconography Refinement:** Unified the double lobby header into one compact header bar, replaced verbose utility labels (`Copy`, `Invite Friend`, `Regenerate Code`, `Close/Open Joining`, `Edit Profile`, `Leave Room`, `Swap Mascot`) with consistent inline SVG icons (`lobbyIcons.tsx`) with `aria-label` and tooltips while keeping primary actions (`Ready Up`, `Start Match`, `Save Settings`, difficulty/rounds) clearly labelled; tightened 3-region grid proportions (`1.85fr` / `minmax(300px, 1fr)`), polished empty Player 2 slot, and aligned settings strip & chat panel height. Automated checks passed; live browser QA pending.
- [x] **D4.2 — Drawing Workspace Redesign:** Redesigned `ActiveMatchScreen.tsx` header (`Round`, player/opponent mascot status pills, Butter-Yellow `Draw: <word>` prompt pill, Tomato timer, Cobalt `Submit Drawing`, `Leave Game`), `DrawingToolbar.tsx` (left vertical inline-SVG tool rail + right pigments/sliders/history/zoom/grid/PNG rail), `DrawingWorkspace.tsx`, and `App.tsx` `<StudioShell>` wiring matching Stitch Concept B Drawing Workspace. Verified in two isolated browser contexts (`DrawHost` + `DrawGuest`, room `3Z47TL`, prompt `penguin`), Light & Dark themes (canvas stays `#FFFFFF`), privacy (opponent canvas stays blank), drawing/grid/zoom/undo/redo interactions, and `768×1024`, `375×812`, `320×568` responsiveness; Vitest 84 files / 495 tests passed (2 skipped), typecheck, eslint, and build passed.
- [ ] **D5.1 — Round Reveal & Score Screen (Stitch Concept B):** Implemented Concept B `RoundRevealPanel.tsx` (side-by-side canonical 4:3 drawing comparison with tilted `VS` badge, `Branded`/`Clean` export & share actions, `The Art Master's Verdict` owl mascot card using `roundRevealAssets.ts`, judging/paused/retry/completed/tie states, and center score differential summary), restyled `MatchReactionBar.tsx`, and added responsive Light & Dark `--studio-*` CSS tokens (`client/src/index.css`). Refined for single-viewport desktop/laptop fit (`1440×900`, `1366×768`, `1280×720`) with viewport-aware 4:3 canvas height (`clamp(160px, calc(100dvh - 460px), 380px)`), compact verdict card, and combined Reaction + upward-opening Quick Chat popover footer bar so opening chat never pushes the page height. Per-criterion breakdowns and AI reasoning are intentionally omitted because `playerRoundScoreSchema` only transmits `roundScore`/`cumulativeScore`. Automated checks passed; live cross-viewport browser visual QA pending.
- [ ] **D5.2 — Next Round Intermission Screen (Stitch Concept B):** Redesigned `NextRoundCountdown.tsx` matching `next_round_intermission/code.html` with Art Master owl mascot (`roundRevealAssets.ts`), sliding blank sketchbook sheet & animated inline SVG pencil stroke, server-synchronized circular SVG progress ring & stamped countdown number (`{n}s` → `DRAW!`), real player matchup strip with `VS` badge, full `prefers-reduced-motion` static fallback, and responsive Light & Dark `--studio-*` CSS (`client/src/index.css`). No independent gameplay timer or fabricated readiness states. Automated checks passed; live cross-viewport browser visual QA pending.
- [ ] **D5.3 — Match Victory / Match Complete Screen (Stitch Concept B):** Redesigned `MatchCompletionCard.tsx` matching `victory_animtion/code.html` with standalone victory/tie/interrupted stage, Art Master owl mascot (`roundRevealAssets.ts`), inline SVG trophy & 8-piece flying art-supplies burst (plays once per `matchId` via `sessionStorage`, settles cleanly on refresh/revisit, full `prefers-reduced-motion` support), final cumulative scoreboard, restrained match summary, and 3-tier `Play Again` / `Return to Lobby` / `Leave Room` actions. Completely unmounted `RoundRevealPanel` from `ActiveMatchScreen`'s `isMatchCompleted` branch so no final drawings, judging UI, or drawing export actions appear on Match Complete. Automated checks passed; live cross-viewport browser visual QA pending.
- [ ] **D5+ — Remaining Screens (Demo Mode)**
- [ ] **D6 — Cross-Viewport QA & Final Verification**
