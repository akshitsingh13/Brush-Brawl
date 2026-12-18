# Draw Battle (Brush-Brawl)

**Draw Battle** is a browser-based, casual **1v1 private-room drawing game**. Two players join a private room, receive the same secret word, draw independently against a server-controlled timer, reveal their drawings simultaneously, and receive structured AI-judged scores across multiple rounds.

- **Live Application:** [https://brush-brawl.vercel.app](https://brush-brawl.vercel.app)
- **Playable Without Setup:** Use **Try Demo** on the landing page for an immediate, client-side single-round preview (simulated opponent & simulated scoring — no account or live AI API call required).

> **Deployment Note:** The live site runs on Vercel Serverless Functions for both the Vite frontend and Express/Socket.IO backend. Because some room timers and Socket.IO room broadcasts are held in process memory, live two-player matches on Vercel are subject to multi-instance serverless limitations (see [Known Limitations](#known-limitations) and [docs/M7_6_DEPLOYMENT_DECISION.md](docs/M7_6_DEPLOYMENT_DECISION.md)).

---

## How the Game Works

1. **Guest Entry:** Players enter with a temporary guest display name (3–16 characters) and preset avatar — no accounts or passwords required.
2. **Private Room & Approval:** One player creates a private room (6-character code + shareable invite link) and configures difficulty (`Easy`, `Medium`, `Hard`), round count (`3` or `5`), and round duration (`30–300s`). The second player requests to join and enters upon host approval (30-second request expiry).
3. **Timed Drawing:** Both players receive the same server-selected word and draw independently on an HTML Canvas while in-progress strokes remain hidden from the opponent.
4. **Simultaneous Reveal & AI Judging:** After both players submit or the server deadline expires, both drawings are revealed together and scored out of 100 by a server-side vision-language model using a fixed 4-part rubric.
5. **Accumulated Scores, Sudden Death & Rematch:** Scores accumulate across rounds. A tie triggers Sudden Death rounds until a decisive winner emerges, followed by PNG downloads, live emoji reactions, mutual rematch, or return to lobby.

---

## Key Features

- **Framework-Independent HTML Canvas Engine:** Smooth pointer/touch strokes, eraser, color palette, opacity, line/rectangle/circle shapes, undo/redo history, zoom/pan, keyboard shortcuts, and clean 1200×900 PNG export (excluding UI overlays/grid).
- **Server-Authoritative Match Lifecycle:** Explicit state machine (`LOBBY → COUNTDOWN → ROUND_ACTIVE → EVALUATING → ROUND_RESULT → SUDDEN_DEATH / MATCH_COMPLETED`) with server-owned deadlines and idempotent result application.
- **Durable Evaluation & Retry Pipeline:** Per-submission PostgreSQL `Evaluation` rows with atomic lease claiming, attempt-token fencing, bounded automatic retries, provider availability tracking, and manual retry controls.
- **Reconnection & Duplicate-Tab Protection:** HTTP-only signed guest session cookies, 30-second disconnect grace period, snapshot + operation-seq recovery, and single-active-socket enforcement per guest.
- **Playable Demo Mode:** Client-side 1-round solo preview reusing the real drawing engine with explicit disclosure that opponent and scoring are simulated.
- **Accessibility & Preferences:** Persistent Light/Dark/System theme, text size scaling, Web Audio SFX/music toggles, keyboard navigation, reduced-motion support, and an on-demand How to Play guide.

---

## Screenshots

> Screenshots are not yet committed to the repository. Capture the recommended screens below and save them under `docs/screenshots/` to replace these placeholders.

| Screen                   | Recommended Capture                                 | Placeholder                                             |
| ------------------------ | --------------------------------------------------- | ------------------------------------------------------- |
| Landing & Guest Entry    | Guest form, Try Demo CTA, How to Play               | `docs/screenshots/01-landing.png` _(pending)_           |
| Private Room Lobby       | Room code, player cards, match settings, lobby chat | `docs/screenshots/02-lobby.png` _(pending)_             |
| Active Drawing Workspace | Canvas, toolbar, timer HUD, word prompt             | `docs/screenshots/03-drawing-workspace.png` _(pending)_ |
| Reveal & AI Judging      | Side-by-side drawings, 4-category rubric breakdown  | `docs/screenshots/04-reveal-results.png` _(pending)_    |
| Demo Mode Results        | Simulated Demo Results banner & replay controls     | `docs/screenshots/05-demo-results.png` _(pending)_      |

---

## Technology Stack

| Layer                 | Technology                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Frontend**          | React 19, Vite 8, TypeScript, Tailwind CSS 4, HTML Canvas API                                                         |
| **Realtime Client**   | Socket.IO Client 4                                                                                                    |
| **Backend**           | Node.js (v24.x), Express 5, Socket.IO 4, TypeScript                                                                   |
| **Shared Contracts**  | `@draw-battle/shared` workspace with Zod 4 schemas & typed Socket.IO events                                           |
| **Database & ORM**    | Supabase PostgreSQL, Prisma 7 (`@prisma/adapter-pg` + `pg`)                                                           |
| **AI Judge**          | Provider-independent `DrawingJudge` contract; NVIDIA Nemotron 3.5 Super VL (`nvidia/nemotron-3.5-super-vl-120b-a12b`) |
| **Testing & Tooling** | Vitest 5, Playwright (Chromium), ESLint 10, Prettier 3, TypeScript 7 (`tsc`)                                          |

---

## High-Level Architecture

Draw Battle is structured as an npm-workspaces monorepo (`client/`, `server/`, `shared/`) backed by a **modular monolith** server:

```mermaid
flowchart LR
  Browser["Browser (React + Vite + Canvas)"] -->|HTTPS REST / Cookies| API["Express 5 API"]
  Browser -->|Socket.IO WebSocket/Polling| WS["Socket.IO Server"]
  API --> Services["Authoritative Domain Services"]
  WS --> Services
  Services -->|Prisma 7 + pg Pool| DB[("Supabase PostgreSQL")]
  Services -->|DrawingJudge Contract| AI["NVIDIA Nemotron VL API"]
  Shared["@draw-battle/shared (Zod + Types)"] -.-> Browser
  Shared -.-> API
  Shared -.-> WS
```

- **`@draw-battle/client`** renders local canvas strokes immediately at display resolution while syncing normalized operations separately.
- **`@draw-battle/server`** owns room membership, timers, submission deadlines, canonical PNG rendering for AI evaluation, scoring, and recovery.
- **`@draw-battle/shared`** provides Zod schemas, constants (word pool, rubric limits), and Socket.IO event contracts shared across client and server.

For full architectural details and diagrams, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Multiplayer Match Lifecycle

1. **Lobby & Ready Check:** Host configures difficulty, round count, and timer; both players mark ready and host starts the match.
2. **Countdown & Active Round:** Server transitions `LOBBY → COUNTDOWN → ROUND_ACTIVE`, emits the target word and official `endsAt` timestamp, and streams normalized drawing operations only to the owning player's recovery store (opponent never sees live strokes).
3. **Submission & Reveal:** On dual submission or timer expiry, the server locks submissions, marks `revealedAt`, and broadcasts both canonical drawings together (`round:reveal`).
4. **Judging & Next Round:** After both `Evaluation` rows reach `SUCCEEDED`, `MatchResultService` atomically applies round scores, checks Sudden Death / match completion, and starts the 5-second `NextRoundCountdown` or final `MATCH_COMPLETED` screen.

---

## AI Drawing Evaluation

Judging is isolated behind the server-only `DrawingJudge` interface (`server/src/modules/ai-judge/`):

- **Fixed 100-Point Rubric:**
  - Recognizability: `0–40`
  - Key visual features: `0–30`
  - Relevance: `0–15`
  - Completeness: `0–15`
- **Blank Handling:** Blank submissions receive `0` deterministically without calling the AI provider.
- **Durability & Concurrency:** Each submission creates a PostgreSQL `Evaluation` row. Workers acquire an in-process concurrency permit, claim the row with an atomic `attemptToken` and 45s lease (`EVALUATION_LEASE_DURATION_MS`), call the provider outside any DB transaction, validate JSON output with Zod, and persist scores only if the `attemptToken` still matches.
- **Failure & Quota Handling:** Transient errors (`TIMEOUT`, `NETWORK_FAILURE`, `RATE_LIMITED`, `PROVIDER_UNAVAILABLE`) schedule bounded exponential backoff; `QUOTA_EXHAUSTED` sets a cooldown and surfaces a clear manual retry state without silent paid fallbacks.

---

## Security & Reliability

- **Session Security:** Guest session tokens are stored in `HttpOnly` cookies (`SameSite=Lax`, `Secure` in production); PostgreSQL stores only SHA-256 token hashes.
- **Boundary Validation & AuthZ:** All HTTP payloads and Socket.IO events are validated with Zod; room membership, host role, round ownership, and single-submission constraints are enforced server-side.
- **Privacy & Sanitization:** Provider errors, API keys, and stack traces are never exposed to clients; `client/dist` contains zero server secrets.
- **Abuse Controls:** Rate limits on room creation, join requests, lobby chat, in-round presets, and reactions; bounded drawing operation payloads and canvas dimensions.

---

## Local Development Setup

### Prerequisites

- **Node.js:** `v24.x` (verified on `v24.16.0`)
- **npm:** `11.x` (with workspaces support)
- **PostgreSQL:** Supabase PostgreSQL project (or local PostgreSQL for development/testing)

### Installation & Setup

1. **Clone and install dependencies:**

   ```bash
   git clone <repository-url>
   cd art-game-app
   npm install
   ```

2. **Configure environment variables:**

   ```bash
   cp .env.example .env
   ```

   Fill in `.env` with your local/development values (see [Environment Variables](#environment-variables)).

3. **Generate Prisma Client and apply database migrations:**

   ```bash
   npm run db:generate
   npx prisma migrate deploy
   ```

   _(For schema development against a local dev database, `npx prisma migrate dev` is also available; never run `migrate dev` or `db push` against production.)_

4. **Build shared contracts and start development servers:**

   ```bash
   npm run -w @draw-battle/shared build
   npm run dev
   ```

   `npm run dev` runs both `@draw-battle/server` (`http://localhost:3001`) and `@draw-battle/client` (`http://localhost:5173`) concurrently.

---

## Environment Variables

See [.env.example](.env.example). Never commit `.env` or expose server keys with a `VITE_` prefix.

| Variable            | Required                  | Default                               | Purpose                                                                                                 |
| ------------------- | ------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`          | No                        | `development`                         | Runtime mode (`development`, `test`, `production`)                                                      |
| `PORT`              | No                        | `3001`                                | HTTP & Socket.IO server port (`1–65535`)                                                                |
| `CLIENT_ORIGIN`     | No                        | `http://localhost:5173`               | Allowed CORS / Socket.IO client origin                                                                  |
| `DATABASE_URL`      | For DB                    | —                                     | Pooled PostgreSQL runtime URL (`postgres://` or `postgresql://`)                                        |
| `DIRECT_URL`        | For migrations            | —                                     | Direct PostgreSQL URL used by Prisma CLI (`prisma.config.ts`)                                           |
| `TEST_DATABASE_URL` | For DB tests              | —                                     | Opt-in isolated PostgreSQL URL for `m56b`/`m56e` integration tests (never falls back to `DATABASE_URL`) |
| `AI_PROVIDER`       | No                        | —                                     | `nvidia` or `disabled`                                                                                  |
| `AI_MODEL`          | No                        | —                                     | Model ID (e.g. `nvidia/nemotron-3.5-super-vl-120b-a12b`)                                                |
| `NVIDIA_API_KEY`    | When `AI_PROVIDER=nvidia` | —                                     | Server-only NVIDIA API key                                                                              |
| `NVIDIA_BASE_URL`   | No                        | `https://integrate.api.nvidia.com/v1` | NVIDIA OpenAI-compatible API base URL                                                                   |

---

## Testing & Production Build

### Commands (`package.json`)

- `npm run format:check` — Check Prettier formatting
- `npm run typecheck` — Generate Prisma Client, build `shared`, and typecheck all workspaces
- `npm run lint` — Run ESLint across the repository
- `npm test` — Run Vitest unit & integration suites
- `npm run test:e2e` — Run Playwright Chromium E2E suite (requires `npx playwright install chromium` once)
- `npm run build` — Generate Prisma Client and build `shared`, `client`, and `server`

### Latest Verified Results (Pre-Deployment, 2026-12-18)

- **Vitest (`npm test`):** `83` test files passed (`491` tests passed); `2` PostgreSQL integration files (`8` tests) skipped because `TEST_DATABASE_URL` was unset.
- **Playwright (`npm run test:e2e`):** `39` Chromium tests passed (`1.1m`).
- **Typecheck (`npm run typecheck`), Format (`npm run format:check`), Build (`npm run build`), `git diff --check`:** Passed.
- **ESLint:** `npx eslint . --ignore-pattern server/vercel-bundle.mjs` passed (`0` errors); bare `npm run lint` failed on `96` `no-undef` errors in the untracked generated Vercel build artifact `server/vercel-bundle.mjs`.
- **Prisma (`npx prisma migrate status`):** `4` migrations found, database schema up to date.

For full automated, manual, and production smoke-test details, see [docs/TESTING_AND_VERIFICATION_REPORT.md](docs/TESTING_AND_VERIFICATION_REPORT.md).

---

## Deployment Overview

The project is currently deployed to **Vercel** via `vercel.json` (Vercel Services composing `@draw-battle/client` static Vite output and `@draw-battle/server` bundled to `server/vercel-bundle.mjs`) connected to **Supabase PostgreSQL**.

Production smoke checks on `https://brush-brawl.vercel.app` verified `/health` (`HTTP 200`), `/` (`HTTP 200`), guest session creation/restoration, Try Demo end-to-end, How to Play, Settings, room creation, join requests, and lobby Socket.IO updates.

---

## Known Limitations

- **Serverless + In-Memory Multiplayer (Primary Release Blocker):** Vercel runs backend requests across stateless serverless functions while match timers and Socket.IO rooms use in-memory state. Production testing observed missed room broadcasts (`round:reveal`) and delayed/stalled async evaluation updates across instances. Persistent single-node backend hosting migration is deferred ([docs/M7_6_DEPLOYMENT_DECISION.md](docs/M7_6_DEPLOYMENT_DECISION.md)).
- **Production Multiplayer End-to-End Unverified:** A complete two-player production match through final results has not yet been verified on `brush-brawl.vercel.app` (M7.7 remains partially complete).
- **Expired Join Request UI:** During production smoke testing, expired (`0s`) join requests remained visible on the host's incoming list and automated clicks timed out during 1s countdown re-renders; needs investigation.
- **AI Provider Terms:** The NVIDIA `integrate.api.nvidia.com` endpoint is rate-limited and intended for development/prototyping, not commercial production.
- **Cross-Browser & External Testing:** Playwright coverage is Chromium-only (Firefox and WebKit/Safari testing remain incomplete). **M7.5 external user testing** is deferred.
- **Production Load Testing:** High-concurrency multi-instance production load testing remains outstanding.

---

## Future Improvements

1. Migrate the Express + Socket.IO backend to a persistent single-node WebSocket host (e.g., Fly.io, Render, or Railway) while keeping the frontend on Vercel.
2. Complete a full two-player production match verification through final results and fix the expired join-request UI stability issue.
3. Select and validate a commercial-grade production vision-language AI provider.
4. Execute Firefox/Safari cross-browser verification and M7.5 external user testing.
5. Prepare `server/vercel-bundle.mjs` ignore rules in `eslint.config.mjs` / `.gitignore` if keeping Vercel CLI builds.

---

## Documentation Index

- [docs/PRD.md](docs/PRD.md) — Product requirements & V1 scope
- [docs/GAME_RULES.md](docs/GAME_RULES.md) — Authoritative gameplay rules
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture & Mermaid diagrams
- [DESIGN.md](DESIGN.md) — Visual design system & tokens
- [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) — Delivery milestones & status
- [docs/TESTING_AND_VERIFICATION_REPORT.md](docs/TESTING_AND_VERIFICATION_REPORT.md) — Automated, local, and production test report
- [docs/PORTFOLIO.md](docs/PORTFOLIO.md) — Standalone engineering portfolio summary
- [docs/DEMO_VIDEO_PLAN.md](docs/DEMO_VIDEO_PLAN.md) — 3–5 minute demo recording script & asset checklist
- [docs/M7_6_DEPLOYMENT_DECISION.md](docs/M7_6_DEPLOYMENT_DECISION.md) — Hosting & provider audit
- [docs/M7_7_PRODUCTION_SMOKE_REPORT.md](docs/M7_7_PRODUCTION_SMOKE_REPORT.md) — M7.7 production smoke report

---

## License

No license file is currently published in this repository. All rights reserved by the repository owner unless a `LICENSE` file is added.
