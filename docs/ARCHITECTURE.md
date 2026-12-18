# Draw Battle — V1 Architecture

**Status:** Proposed V1 architecture baseline  
**Product:** Draw Battle — private 1v1 multiplayer drawing game

---

## 1. Architecture goals

Version 1 should deliver a complete, reliable 1v1 drawing game without introducing infrastructure that is not yet needed.

Guiding principles:

- One frontend application.
- One backend application.
- One persistent database.
- One initial AI provider.
- Server-authoritative gameplay.
- Modular code boundaries without microservices.
- Keep paid services optional and stay within the project's very limited budget.

This document describes the V1 design, not a guarantee of production reliability. Reliability depends on implementation, testing, deployment constraints and provider availability.

## 2. V1 technology stack

| Layer | Technology | Responsibility |
|---|---|---|
| Frontend | React + Vite + TypeScript | Browser application |
| Styling | Tailwind CSS | Responsive UI |
| Drawing | HTML Canvas API | Drawing surface and tools |
| Client networking | Socket.IO Client | Real-time communication |
| Backend | Node.js + Express + TypeScript | HTTP API and application logic |
| Multiplayer | Socket.IO | Rooms, game events and drawing synchronization |
| Database | Supabase PostgreSQL | Persistent application data |
| ORM | Prisma | Database access and migrations |
| Image storage | Supabase Storage | Temporary storage of drawing images when needed |
| AI judging | NVIDIA Nemotron 3.5 Super VL (`nvidia/nemotron-3.5-super-vl-120b-a12b`) | Initial provider behind `DrawingJudge` (`https://integrate.api.nvidia.com/v1`, superseding earlier Gemini candidate) |
| Validation | Zod | Validate API, socket and AI payloads |
| Testing | Vitest + Playwright | Unit, integration and browser E2E tests |
| Source control | Git + GitHub | Version control and collaboration |
| Repository | Monorepo | Client, server and shared code in one repository |

The initial AI provider is NVIDIA (`nvidia/nemotron-3.5-super-vl-120b-a12b` via `https://integrate.api.nvidia.com/v1`, OpenAI-compatible `/chat/completions`, superseding the earlier Gemini candidate), subject to trial-term, quota and evaluation-quality checks. Do not assume unlimited free usage or production rights on trial endpoints.

## 3. High-level system design

```text
                    ┌──────────────────────────────┐
                    │       React Frontend         │
                    │ Landing · Guest · Lobby      │
                    │ Canvas · Gameplay · Results  │
                    └──────────────┬───────────────┘
                                   │
                   ┌───────────────┴────────────────┐
                   │                                │
              REST / HTTP                       Socket.IO
         Guest session, rooms             Lobby, drawing, game,
          and basic operations             presence and results
                   │                                │
                   └───────────────┬────────────────┘
                                   │
                    ┌──────────────▼───────────────┐
                    │       Node.js Backend        │
                    │ Express + Socket.IO          │
                    │ Guest · Rooms · Game         │
                    │ Drawing · AI Judge · Results │
                    └───────────┬───────────┬──────┘
                                │           │
                   ┌────────────▼───┐   ┌───▼────────────┐
                   │ Supabase       │   │ AI Provider    │
                   │ PostgreSQL     │   │ (NVIDIA NIM)   │
                   │ Storage        │   └────────────────┘
                   └────────────────┘
```

### Communication responsibilities

- **REST API:** guest session creation/recovery and room creation/joining operations where request-response semantics are appropriate.
- **Socket.IO:** lobby updates, player presence, countdowns, gameplay, drawing operations, chat, reactions and results.
- **Backend:** validates requests and owns all authoritative game decisions.
- **Supabase:** stores persistent data and drawing files that need temporary retention.
- **AI Provider (initial: NVIDIA NIM):** evaluates submitted drawings through a backend-only adapter implementing the provider-independent `DrawingJudge` contract.

The frontend must never call the AI provider directly or contain provider API keys.

## 4. Architecture style

Use a **modular monolith**.

The application is deployed as one backend service, but its code is separated into modules with clear responsibilities. Modules communicate through service functions rather than duplicating business logic.

Do not introduce microservices, Redis, Kafka, Kubernetes or a separate AI server in V1.

## 5. Frontend architecture

Organize the frontend by product feature. Keep the drawing engine independent of React UI components.

```text
client/
└── src/
    ├── app/
    │   ├── App.tsx
    │   └── routes.tsx
    ├── components/
    │   ├── ui/
    │   └── layout/
    ├── features/
    │   ├── landing/
    │   ├── guest/
    │   ├── lobby/
    │   ├── drawing/
    │   │   ├── components/
    │   │   ├── tools/
    │   │   ├── hooks/
    │   │   └── canvas/
    │   ├── gameplay/
    │   ├── results/
    │   └── demo/
    ├── services/
    │   └── api.ts
    ├── socket/
    │   ├── socket.ts
    │   └── events.ts
    ├── hooks/
    ├── store/
    └── main.tsx
```

### Frontend rules

- Canvas drawing logic belongs in a dedicated drawing engine, not inside large React components.
- Render local drawing input immediately for responsive feedback.
- Synchronize drawing operations with the backend separately from local rendering.
- Keep authoritative match state separate from temporary UI state.
- Reuse the same drawing engine for live matches and demo mode.
- Start with React state. Add a shared state library only if cross-component state becomes difficult to manage.

## 6. Backend architecture

Use one Node.js application with Express and Socket.IO.

```text
server/
└── src/
    ├── config/
    ├── modules/
    │   ├── guest/
    │   ├── rooms/
    │   ├── lobby/
    │   ├── game/
    │   ├── drawing/
    │   ├── ai-judge/
    │   ├── results/
    │   └── reports/
    ├── sockets/
    │   ├── index.ts
    │   ├── middleware.ts
    │   └── handlers/
    ├── database/
    │   └── prisma.ts
    ├── middleware/
    ├── utils/
    ├── app.ts
    └── server.ts
```

### Module responsibilities

| Module | Responsibility |
|---|---|
| `guest` | Create and validate guest sessions |
| `rooms` | Create, join, leave rooms; host controls and room lifecycle |
| `lobby` | Ready status and lobby chat |
| `game` | State machine, round lifecycle, timers and scoring |
| `drawing` | Validate drawing operations, synchronize and create snapshots |
| `ai-judge` | Define provider-independent `DrawingJudge` contract, prepare evaluation requests, invoke configured provider adapter and validate responses |
| `results` | Match results, drawing downloads and rematches |
| `reports` | Store user reports |
| `sockets` | Socket connection setup, authentication and event handlers |
| `database` | Prisma client and database access configuration |

Socket handlers should validate the incoming event, authorize the player and call the appropriate module service. They should not contain the core game rules or directly calculate scores.

## 7. Server-authoritative game lifecycle

The backend is the single source of truth for:

- Room membership and host permissions.
- Player ready status.
- Current match and round state.
- Round start and end times.
- Accepted drawing submissions.
- AI evaluation status.
- Official scores and match winner.

Implement the game as a state machine with explicit transitions.

```text
LOBBY
  │ both players ready; host starts
  ▼
COUNTDOWN
  │ countdown completes
  ▼
ROUND_ACTIVE
  │ timer ends or both submit
  ▼
EVALUATING
  │ required evaluations complete
  ▼
ROUND_RESULT
  │ more rounds remain
  ├──────────────────────► COUNTDOWN
  │
  │ final round is tied
  ▼
SUDDEN_DEATH
  │ start another round
  └──────────────────────► COUNTDOWN

ROUND_RESULT
  │ final winner determined
  ▼
MATCH_COMPLETED
```

### State transition rules

- Only valid transitions are accepted.
- Only the two authorized players may perform gameplay actions.
- A player can submit at most once per round.
- A submission after the round has ended (and its 5-second post-expiry finalization window has closed) is rejected.
- The server owns the countdown, round timer, 5-second post-expiry finalization window, and 5-second `ROUND_RESULT` display duration; client clocks are display-only.
- Official scores are calculated by the server.
- Duplicate submissions and duplicate evaluations must be prevented.
- A tied final score triggers Sudden Death according to the game rules.
- A disconnect grace-period forfeit ends the match as `MATCH_COMPLETED` with the remaining player as winner; `INTERRUPTED` is reserved for unrecoverable system failures without a valid winner.

## 8. Socket.IO communication

Use Socket.IO for live events. Event names below are proposed V1 names and should be finalized in a shared event contract.

| Event group | Client-to-server examples | Server-to-client examples |
|---|---|---|
| Room | `room:create`, `room:join`, `room:leave` | `room:created`, `room:joined`, `room:updated` |
| Lobby | `player:ready` | `player:updated` |
| Game | `game:start` | `game:countdown`, `game:started`, `round:ended`, `round:reveal` |
| Drawing | `drawing:operation`, `drawing:sync` | `drawing:operation`, `drawing:snapshot` |
| Submission | `round:submit` | `round:submitted` |
| Results | — | `round:result`, `match:result` |
| Social | `chat:send`, `reaction:send` | `chat:message`, `reaction:received` |
| Rematch | `rematch:request` | `rematch:updated` |

Every event must be authenticated, schema-validated, rate-limited where appropriate and checked against room membership and game state.

## 9. Drawing synchronization

### V1 approach

1. Render drawing input locally immediately.
2. Batch drawing operations before sending them through Socket.IO (M3.6); single-operation protocol is established in M3.5.
3. Server validates player identity, active room membership, active round, unsubmitted lock, payload size and operation schema.
4. Server assigns an authoritative monotonic sequence number and stores each accepted operation in the sender's **private per-player drawing stream** keyed by `(roomId, roundId, guestId)`.
5. **No opponent broadcast during active rounds:** Accepting and storing an operation only updates the sender's private stream (and may acknowledge/sync to the sender's own session). Opponent drawing operations must **never** be relayed to the opponent during `ROUND_ACTIVE` or `SUDDEN_DEATH`.
6. Maintain operation sequence numbers and periodic server-side snapshots for recovery (M3.6).
7. At timer expiry, the server enters a 5-second post-expiry finalization window while the client locks the canvas and flushes pending operations or submits the latest local drawing directly.
8. **Reveal only after both submissions are secured:** Both players' secured drawing references/operations are delivered simultaneously via `round:reveal` only after both submissions are secured, before AI evaluation begins. Raw image binaries are not broadcast over Socket.IO; only canonical drawing operations or signed/authorized artifact references are exposed.

Use normalized coordinates between `0` and `1` so drawing operations can be replayed at different canvas sizes.

Example operation:

```ts
type DrawingOperation = {
  type: "stroke";
  sequence: number;
  points: Array<{ x: number; y: number }>;
  color: string;
  size: number;
};
```

The full operation schema must also cover the supported tools (eraser, line, rectangle, circle, clear, etc.) and enforce limits on point count, brush size and payload size.

Do not send a complete canvas image for every pointer movement.

### Reconnection and recovery

- Client retains its local drawing while connected and during transient network failures.
- Server maintains current drawing state and periodic snapshots.
- Reconnecting clients are authenticated and re-authorized for the room.
- Server sends the latest snapshot and any operations after that snapshot, where available.
- Operation sequence numbers help detect gaps and duplicates.
- The game timer continues during the 30-second disconnect grace period, as specified by the game rules.

## 10. Database architecture

Use Supabase PostgreSQL with Prisma.

### Initial V1 entities

| Entity | Purpose | Example fields |
|---|---|---|
| `Guest` | Guest identity | `id`, `username`, `avatar`, session metadata |
| `Room` | Private room | `id`, `code`, `hostId`, `status`, settings |
| `RoomMembership` | Room-player relationship | `roomId`, `guestId`, `joinedAt` |
| `Match` | Match record | `id`, `roomId`, `status`, final scores, winner |
| `Round` | Match round | `id`, `matchId`, `roundNumber`, `targetWord`, `status` |
| `DrawingSubmission` | Final drawing submission | `id`, `roundId`, `guestId`, image reference, submitted time |
| `Evaluation` | AI evaluation | `submissionId`, model ID, rubric version, scores, status |
| `Report` | User report | reporter, reported guest, reason, context |

`Match` can hold the final result fields in V1; a separate `MatchResult` table is not necessary initially.

### Persistence responsibilities

| Data | Location |
|---|---|
| Guest identity and session-token hash | PostgreSQL |
| Room, match and round records | PostgreSQL |
| Official scores and evaluations | PostgreSQL |
| Reports | PostgreSQL |
| Drawing image files retained for results | Supabase Storage |
| Active socket connections | Backend memory |
| Active timer handles | Backend memory |
| Live drawing state | Backend memory, with periodic durable snapshots/checkpoints |

Store image references in PostgreSQL, not image binaries. Apply a cleanup policy to temporary images and expired room/match data.

Use database constraints and transactions for operations that must not be duplicated or partially applied. For example, submission acceptance and evaluation-job creation must be idempotent.

### Restart recovery

A single backend instance is assumed for V1. In-memory state disappears on restart, so persist important state transitions, accepted submissions, scores and drawing checkpoints.

On restart, recover from the latest valid persisted state where possible. If a match cannot safely resume, mark it interrupted rather than inventing a result.

## 11. AI judging

Use NVIDIA (`nvidia/nemotron-3.5-super-vl-120b-a12b`) as the initial provider behind the provider-independent `DrawingJudge` contract (`judge.contract.ts`, superseding the earlier Gemini candidate).

```text
server/src/modules/ai-judge/
├── judge.contract.ts     # Provider-independent DrawingJudge interface & schemas (M5.1)
├── image-preparation.ts  # Server-side canonical DrawingOperation[] -> PNG rasterizer (M5.3B)
├── nvidia.provider.ts    # OpenAI-compatible NVIDIA NIM adapter (M5.3B)
├── provider.factory.ts   # AI_PROVIDER startup selection factory (M5.3B)
├── judge.prompt.ts       # Fixed rubric prompt builder (M5.4)
└── judge.schema.ts       # Provider response schema validation (M5.5)
```

### Provider independence & environment configuration

- `matchReveal.service.ts`, `matchResult.service.ts`, and `matchStateMachine.ts` depend only on `DrawingJudge` (`judge.contract.ts`) and never import provider SDKs or NVIDIA-specific types.
- Select and configure the active provider via server-only environment variables (in root `.env`, ignored by Git, never `VITE_`-prefixed):
  - `AI_PROVIDER=nvidia`
  - `AI_MODEL=nvidia/nemotron-3.5-super-vl-120b-a12b`
  - `NVIDIA_API_KEY` (required on server startup when AI judging is enabled; never logged or exposed)
  - `NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1`
- `judge.prompt.ts` (`JUDGE_PROMPT_VERSION = 'v1'`) builds provider-independent evaluation instructions (fixed 40/30/15/15 rubric, difficulty-aware visual expectations without score bonuses/penalties, semantic fairness, and untrusted-image prompt-injection defenses). Increment `JUDGE_PROMPT_VERSION` whenever prompt instructions or rubric guidance change.
- `judge.schema.ts` enforces the provider validation boundary: `judgeStructuredOutputSchema` (`.strict()`) validates integer criterion bounds (`recognizability`, `keyVisualFeatures`, `relevance`, `completeness`), exact `totalScore` sum consistency, and bounded `reasoning`, while `JudgeProviderError` classifies HTTP, transport, refusal, truncation, parse, schema, and score-consistency failures with sanitized messages.
- Future providers can be added by: (1) implementing `DrawingJudge` in `server/src/modules/ai-judge/`, (2) adding provider-specific env config, (3) registering the adapter in the provider factory selected by `AI_PROVIDER`, and (4) running the same contract and evaluation tests.

### Evaluation flow

1. Both players submit drawings.
2. Backend validates submissions and prevents duplicates.
3. Blank drawings receive zero without an AI request.
4. Non-blank drawings are placed in a small in-process evaluation queue with limited concurrency.
5. Judge service prepares the image (text + `image_url`) and sends the target word, difficulty and fixed rubric to the configured provider adapter (`POST /chat/completions` with `response_format: { type: "json_schema", ... }`).
6. Validate the response using Zod.
7. Backend calculates and validates the official score.
8. Persist the evaluation and update match state.
9. Broadcast results through Socket.IO.

### Scoring rubric

| Criterion | Weight |
|---|---:|
| Recognizability | 40 |
| Key visual features | 30 |
| Relevance | 15 |
| Completeness | 15 |
| **Total** | **100** |

### AI reliability rules

- Both players in a match use the same model and rubric version.
- Store model ID and rubric version with each evaluation.
- Limit output tokens and response length.
- Apply request timeouts and a limited retry policy.
- Ensure a submission is evaluated at most once successfully.
- Do not silently switch to a paid provider.
- If the free quota is exhausted or the provider is unavailable, preserve submissions and pause evaluation with a clear failure state.
- Keep API keys on the backend only.

No separate AI server or external job-queue infrastructure is required in V1.

## 12. Guest sessions and security

V1 does not have conventional user accounts, but it still needs secure guest identity.

- Generate guest identities server-side.
- Issue a cryptographically secure session token.
- Store the token in an HttpOnly, Secure cookie.
- Store only a hash of the session token in PostgreSQL.
- Authenticate Socket.IO connections using the guest session.
- Check room membership and player identity for every gameplay event.
- Enforce host permissions on the server.
- Validate request and event payloads using Zod.
- Apply rate limits to room creation, joining and chat.
- Restrict drawing payload sizes, point counts and image dimensions.
- Keep provider API keys in server-side environment variables.

Do not trust client-provided scores, winner declarations, timer values or player roles.

## 13. Deployment architecture

| Component | V1 target requirement | Current portfolio deployment |
|---|---|---|
| Frontend | Static hosting | Vercel (`@draw-battle/client` Vite build) |
| Backend | One persistent Node.js instance with WebSocket support | Vercel Serverless Function (`server/vercel-bundle.mjs` via `vercel.json` Services) |
| Database | Supabase PostgreSQL | Supabase PostgreSQL (pooled runtime + direct migrations) |
| Image storage | Supabase Storage | Canonical `DrawingOperation[]` artifacts in PostgreSQL (`DrawingSubmission`) |
| AI | NVIDIA (`nvidia/nemotron-3.5-super-vl-120b-a12b`) behind `DrawingJudge` | NVIDIA prototyping API (`integrate.api.nvidia.com/v1`) |
| Source control | GitHub | GitHub (local Vercel CLI deploys) |

### Vercel Serverless vs. In-Memory Realtime Limitation

While critical match state, submissions, evaluations, scores, rematch deadlines, and return-to-lobby timestamps are persisted in PostgreSQL, **Socket.IO rooms, active socket connections, round timers, and the `EvaluationConcurrencyLimiter` semaphore live in Node.js process memory**.

In the current Vercel deployment, incoming `/api/*` and `/socket.io/*` requests may run on separate ephemeral serverless function instances:

- **Multi-instance broadcast gaps:** A Socket.IO `room:reveal` or `round:result` emit on one function instance will not reach a player's WebSocket connected to a different instance.
- **Timer & background task lifecycle:** Serverless invocations can be frozen or terminated after HTTP/WS responses, interrupting in-memory countdown timers or post-acknowledgement async evaluation loops.

For reliable unrestricted multiplayer, the backend must be migrated to a persistent single-node WebSocket host (see [docs/M7_6_DEPLOYMENT_DECISION.md](M7_6_DEPLOYMENT_DECISION.md)).

```mermaid
flowchart LR
  subgraph Client["Browser Client (React + Vite)"]
    Canvas["HTML Canvas Engine"]
    Demo["Client Demo Mode (Simulated)"]
    SockClient["Socket.IO Client"]
  end

  subgraph Vercel["Vercel Deployment (vercel.json)"]
    Static["Frontend Static CDN"]
    Serverless["Backend Node Function (Express + Socket.IO)"]
  end

  DB[("Supabase PostgreSQL (Prisma 7)")]
  NVIDIA["NVIDIA Nemotron VL API"]

  Client -->|HTTPS| Static
  Client -->|"/api/* & /health"| Serverless
  SockClient -->|"/socket.io/*"| Serverless
  Serverless -->|Prisma + pg.Pool| DB
  Serverless -->|DrawingJudge| NVIDIA
```

### Multiplayer Match Lifecycle & Client/Server Flow

```mermaid
stateDiagram-v2
  [*] --> LOBBY: Room created & joined
  LOBBY --> COUNTDOWN: Both ready + Host start
  COUNTDOWN --> ROUND_ACTIVE: 3s countdown complete
  ROUND_ACTIVE --> EVALUATING: Both submitted OR deadline expired
  EVALUATING --> ROUND_RESULT: Both evaluations SUCCEEDED
  ROUND_RESULT --> COUNTDOWN: Next round (5s)
  ROUND_RESULT --> SUDDEN_DEATH: Tied after final round
  SUDDEN_DEATH --> EVALUATING: Sudden death submissions
  ROUND_RESULT --> MATCH_COMPLETED: Decisive winner
  MATCH_COMPLETED --> LOBBY: Rematch or Return to Lobby
```

### AI Evaluation Flow (Per-Submission Durable Pipeline)

```mermaid
flowchart TD
  Start["Round Revealed (2 Submissions)"] --> Ensure["TX 1: ensureRoundEvaluations()"]
  Ensure --> Slot["Acquire In-Process Semaphore Slot"]
  Slot --> Claim["TX 2: claimEvaluationAttempt() (Atomic attemptToken + 45s lease)"]
  Claim --> Blank{"Submission isBlank?"}
  Blank -->|Yes| Zero["Persist SUCCEEDED score = 0 (No AI call)"]
  Blank -->|No| Render["Render Canonical 1200x900 PNG + Call DrawingJudge"]
  Render -->|Valid JSON & Zod pass| SaveOK["TX 3: Persist SUCCEEDED if attemptToken matches"]
  Render -->|Retryable error| SaveRetry["TX 3: Persist FAILED + Schedule bounded backoff"]
  Render -->|Quota / Non-retryable| SaveFail["TX 3: Persist FAILED (Manual retry / cooldown)"]
  SaveOK --> Ready{"Both SUCCEEDED?"}
  Ready -->|Yes| Apply["MatchResultService.applyEvaluatedResult()"]
  Ready -->|No| Wait["Remain in EVALUATING (Recovery / Retry)"]
```

Because the project budget is approximately ₹100–₹200, free-tier limits, inactivity behavior, database retention, and AI quotas must be verified before choosing production providers. Do not assume free hosting guarantees uninterrupted service.

## 14. Testing strategy

### Vitest

Use for:

- Game state transitions.
- Scoring calculations.
- Room and host permissions.
- Submission validation.
- Drawing-operation validation.
- AI response schema validation.
- Reconnection and recovery logic.

### Playwright

Use for:

- Guest creates and joins a room.
- Two players complete a match.
- Drawing synchronization between two browser contexts.
- Timer and round transitions.
- Disconnect and reconnect.
- Results and rematch.
- Demo mode.

Test two-player flows using two independent browser contexts, not only one browser session.

## 15. V1 project structure

```text
draw-battle/
│
├── client/
│   └── src/
│       ├── app/
│       ├── components/
│       ├── features/
│       │   ├── landing/
│       │   ├── guest/
│       │   ├── lobby/
│       │   ├── drawing/
│       │   ├── gameplay/
│       │   ├── results/
│       │   └── demo/
│       ├── services/
│       ├── socket/
│       └── main.tsx
│
├── server/
│   └── src/
│       ├── modules/
│       │   ├── guest/
│       │   ├── rooms/
│       │   ├── lobby/
│       │   ├── game/
│       │   ├── drawing/
│       │   ├── ai-judge/
│       │   ├── results/
│       │   └── reports/
│       ├── sockets/
│       ├── database/
│       ├── middleware/
│       ├── config/
│       ├── app.ts
│       └── server.ts
│
├── shared/
│   └── src/
│       ├── types/
│       ├── schemas/
│       ├── events/
│       └── constants/
│
├── prisma/
│   ├── schema.prisma
│   └── migrations/
│
├── docs/
│   ├── PRD.md
│   ├── GAME_RULES.md
│   ├── ARCHITECTURE.md
│   └── IMPLEMENTATION_PLAN.md
│
├── AGENTS.md
├── README.md
├── package.json
└── .gitignore
```

## 16. Explicitly out of scope for V1

Do not implement these unless a validated requirement makes them necessary:

- Redis or distributed Socket.IO adapters.
- Kafka or external message brokers.
- Microservices.
- Kubernetes.
- Multiple AI providers or automatic paid fallback.
- Separate AI service.
- Public matchmaking.
- User accounts and social login.
- Leaderboards and match history.
- Spectator mode.
- Multi-instance backend scaling.

## 17. V1 implementation sequence

1. **Foundation:** Monorepo, TypeScript setup, shared types, Express, Prisma and Supabase connection.
2. **Guest and rooms:** Guest sessions, room creation/joining, lobby and host controls.
3. **Drawing engine:** Canvas tools, shapes, undo/redo, touch, snapshots and local rendering.
4. **Multiplayer:** Socket.IO authentication, room events and drawing synchronization.
5. **Game engine:** Countdown, timers, round transitions, submissions, scoring and Sudden Death.
6. **AI judging:** Provider-independent `DrawingJudge` contract, NVIDIA Nemotron 3.5 Super VL adapter, rubric, response validation, quota handling and retries.
7. **Results and social features:** Results, downloads, reactions, rematch and reporting.
8. **Demo and launch:** Simulated opponent, E2E testing, security review, deployment and external user testing.

---

## 18. V1 architecture decisions summary

| Decision | V1 choice |
|---|---|
| Architecture style | Modular monolith |
| Repository | Monorepo |
| Frontend | React + Vite + TypeScript |
| Backend | Node.js + Express + TypeScript |
| Realtime | Socket.IO |
| Database | Supabase PostgreSQL |
| ORM | Prisma |
| Validation | Zod |
| Drawing | HTML Canvas API |
| AI provider | NVIDIA (`nvidia/nemotron-3.5-super-vl-120b-a12b`) behind `DrawingJudge`, subject to trial-term/quota evaluation |
| Testing | Vitest + Playwright |
| Backend deployment | Single persistent instance |
| Scaling infrastructure | Deferred until needed |

**Architecture principle:** Build the smallest system that can deliver the complete V1 experience reliably. Keep module boundaries clean, make game decisions server-authoritative, persist critical state, and avoid infrastructure that the first release does not need.
