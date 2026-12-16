# Draw Battle

Draw Battle is a planned browser-based, casual **1v1 private-room drawing game** in which two friends will receive the same word, draw independently against a server-controlled timer, reveal their artwork together, and compete for the highest AI-judged score.

> **Status:** Foundation milestone (**M0**) in progress. The monorepo, client shell, Express + Socket.IO server shell, shared Zod contracts, environment validation, Prisma schema, and test/lint/build tooling are implemented. Gameplay, guest authentication, private rooms, AI judging, and live Supabase connectivity are planned for milestones **M1–M7**.

---

## Project Vision & Gameplay Overview

Draw Battle is designed for spontaneous, low-friction play between friends without accounts, downloads, or complex setup:

1. **Private Room:** One player creates a private room with a 6-character code or invite link and configures the difficulty, round count (3 or 5), and round timer (30–300s).
2. **Timed Drawing:** Both players receive the same server-selected word and draw independently on an HTML Canvas while their in-progress work stays hidden from the opponent.
3. **Simultaneous Reveal & AI Judging:** Once both drawings are submitted or the timer expires, both drawings are revealed together and scored out of 100 by a server-side AI evaluator.
4. **Sudden Death & Rematch:** Scores accumulate across rounds. Ties enter Sudden Death until a decisive round determines the winner, followed by reactions, PNG downloads, and mutual rematch options.

---

## V1 Planned Features

- **Guest Identity & Private Rooms (M1):** Ephemeral guest sessions (3–16 char username + preset avatar), host-approved join requests, lobby settings, ready states, and limited lobby chat/reporting.
- **Drawing Engine (M2):** Framework-independent HTML Canvas engine with brush variants, eraser, colour picker, opacity, line/rectangle/circle shapes, undo/redo, zoom/pan, touch support, and PNG export.
- **Realtime Multiplayer (M3):** Authenticated Socket.IO communication, batched normalized drawing operation sync, snapshots, and 30-second disconnect grace-period recovery.
- **Match Engine (M4):** Server-authoritative state machine (`LOBBY → COUNTDOWN → ROUND_ACTIVE → EVALUATING → ROUND_RESULT → SUDDEN_DEATH / MATCH_COMPLETED`).
- **AI Judging (M5):** Provider-independent backend `DrawingJudge` contract (initial provider: NVIDIA Nemotron 3.5 Super VL `nvidia/nemotron-3.5-super-vl-120b-a12b`, superseding earlier Gemini candidate) using a fixed 100-point rubric (Recognizability 40, Key visual features 30, Relevance 15, Completeness 15).
- **Results, Social & Demo Mode (M6–M7):** Real-time emoji reactions, PNG downloads, mutual rematch, accessibility baseline, and a simulated single-round Demo Mode.

---

## Tech Stack

| Layer             | Technology                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend          | React 19, Vite 8, TypeScript (Tailwind CSS planned)                                                                                   |
| Drawing           | HTML Canvas API _(planned in M2)_                                                                                                     |
| Backend           | Node.js, Express 5, Socket.IO 4, TypeScript                                                                                           |
| Shared Contracts  | Zod 4                                                                                                                                 |
| Database & ORM    | Supabase PostgreSQL _(deferred)_, Prisma 7 (`@prisma/adapter-pg` + `pg`)                                                              |
| Tooling & Testing | npm workspaces, TypeScript 7 (`tsc`) + TypeScript 6 API (`typescript-eslint`), ESLint 10, Prettier 3, Vitest 5, Playwright (Chromium) |

---

## Architecture Overview

Draw Battle uses a **modular monolith** backend and a **feature-oriented** frontend sharing runtime Zod schemas and TypeScript contracts via `@draw-battle/shared`:

- **`@draw-battle/client`** renders the UI and local canvas input immediately, treating the backend as the single source of truth for rooms, timers, submissions, and scores.
- **`@draw-battle/server`** exposes Express HTTP routes (currently `GET /health`) and Socket.IO on a shared Node HTTP server, with lazy PostgreSQL initialization via `getPrismaClient()`.
- **`@draw-battle/shared`** provides pure, framework-agnostic Zod schemas, inferred types, constants, and typed Socket.IO event interfaces.

For detailed specifications, see [docs/PRD.md](docs/PRD.md), [docs/GAME_RULES.md](docs/GAME_RULES.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [DESIGN.md](DESIGN.md), and [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

---

## Monorepo Directory Structure

```text
draw-battle/
├── client/                 # @draw-battle/client — React + Vite + TypeScript frontend
├── server/                 # @draw-battle/server — Express + Socket.IO + Prisma backend
│   └── tests/              # Server unit & env loading tests (Vitest)
├── shared/                 # @draw-battle/shared — Zod schemas, constants, Socket.IO contracts
│   └── tests/              # Shared validation & invariant tests (Vitest)
├── prisma/                 # Prisma schema (PostgreSQL + partialIndexes)
├── tests/
│   └── e2e/                # Playwright browser smoke tests
├── docs/                   # PRD, GAME_RULES, ARCHITECTURE, IMPLEMENTATION_PLAN
├── skills/                 # Project-specific agent workflow guides
├── .env.example            # Safe environment variable template
├── eslint.config.mjs       # Root ESLint flat configuration
├── playwright.config.ts    # Playwright Chromium + Vite webServer config
├── prisma.config.ts        # Prisma CLI configuration (uses DIRECT_URL)
├── tsconfig.base.json      # Shared strict TypeScript compiler options
└── vitest.config.mts       # Root Vitest configuration
```

---

## Prerequisites

- **Node.js:** `v24.x` (developed and verified on `v24.16.0`)
- **npm:** `11.x` (with npm workspaces support)

---

## Local Installation & Development Setup

1. **Install dependencies** (from the repository root):

   ```bash
   npm install
   ```

2. **(Optional) Create a local `.env` file** from the template if you want to override local defaults (not required for the M0 foundation; Supabase credentials such as `DATABASE_URL` and `DIRECT_URL` are not needed yet):

   ```bash
   cp .env.example .env
   ```

3. **Generate Prisma Client and build the shared package:**

   ```bash
   npm run db:generate
   npm run -w @draw-battle/shared build
   ```

4. **Start the development servers** (in separate terminals):

   ```bash
   # Terminal 1 — Backend (http://localhost:3001, GET /health)
   npm run -w @draw-battle/server dev

   # Terminal 2 — Frontend (http://localhost:5173)
   npm run -w @draw-battle/client dev
   ```

---

## Environment Variables

Configure local overrides in `.env` (gitignored). See [.env.example](.env.example):

| Variable        | Required in M0 | Default                 | Description                                                               |
| --------------- | -------------- | ----------------------- | ------------------------------------------------------------------------- |
| `NODE_ENV`      | No             | `development`           | Runtime environment (`development`, `test`, `production`)                 |
| `PORT`          | No             | `3001`                  | HTTP and Socket.IO server listening port (`1–65535`)                      |
| `CLIENT_ORIGIN` | No             | `http://localhost:5173` | Allowed frontend origin URL (`http://` or `https://`)                     |
| `DATABASE_URL`  | No _(M0.7)_    | —                       | Pooled Supabase PostgreSQL runtime URL (`postgres://` or `postgresql://`) |
| `DIRECT_URL`    | No _(M0.7)_    | —                       | Direct PostgreSQL URL used exclusively by Prisma CLI migrations           |

---

## Available npm Scripts

### Root Scripts

| Command                | Description                                                                     |
| ---------------------- | ------------------------------------------------------------------------------- |
| `npm run build`        | Generates Prisma Client, then builds `shared`, `client`, and `server`           |
| `npm run typecheck`    | Generates Prisma Client, builds `shared`, and typechecks all workspaces         |
| `npm test`             | Generates Prisma Client, builds `shared` & `server`, and runs all Vitest suites |
| `npm run test:e2e`     | Runs Playwright E2E smoke tests in Chromium against the Vite dev server         |
| `npm run lint`         | Runs ESLint across all workspaces and root config files                         |
| `npm run format`       | Formats matching repository files with Prettier                                 |
| `npm run format:check` | Checks formatting without modifying files                                       |
| `npm run db:validate`  | Validates `prisma/schema.prisma` offline                                        |
| `npm run db:generate`  | Generates Prisma Client into `server/src/generated/prisma`                      |

### Workspace Scripts

- **Client (`@draw-battle/client`):** `dev`, `build`, `preview`, `typecheck`
- **Server (`@draw-battle/server`):** `dev` (`tsx watch src/server.ts`), `build`, `start`, `typecheck`, `test`
- **Shared (`@draw-battle/shared`):** `build`, `typecheck`, `test`

---

## Testing

### Unit & Integration Tests (Vitest)

```bash
npm test
```

Runs Vitest across `shared/tests/` (Zod validation, error formatting, room state invariants) and `server/tests/` (environment parsing and `.env` file loading). Workspace-scoped runs are also supported:

```bash
npm run -w @draw-battle/shared test
npm run -w @draw-battle/server test
```

### End-to-End Browser Tests (Playwright)

Install the Chromium browser binary once before the first run:

```bash
npx playwright install chromium
```

Then run the E2E suite (automatically launches `@draw-battle/client` on port `5173`):

```bash
npm run test:e2e
```

---

## Database & Supabase Setup Status

- `prisma/schema.prisma` defines the 8 initial V1 entities (`Guest`, `Room`, `RoomMembership`, `Match`, `Round`, `DrawingSubmission`, `Evaluation`, `Report`), explicit relations, and a partial active-room unique index (`closed_at IS NULL`) using Prisma 7's `partialIndexes` preview feature.
- `server/src/database/prisma.ts` initializes `PrismaClient` lazily via `@prisma/adapter-pg` and `pg.Pool` so the server and `GET /health` run without a database connection.
- **Not yet configured:** A remote Supabase project has not been provisioned and `prisma migrate dev` has not been executed against a live database.

---

## Current Implementation Progress & Known Limitations

- **Completed (M0.1–M0.8):**
  - Monorepo workspaces (`client`, `server`, `shared`), strict TypeScript configs, and dual TypeScript 7 (`tsc`) / TypeScript 6 (`typescript-eslint`) setup.
  - Minimal React + Vite client shell and Express + Socket.IO server shell with `GET /health` and graceful `SIGINT`/`SIGTERM` shutdown.
  - Shared Zod contracts, typed Socket.IO event interfaces, and server environment validation.
  - Prisma 7 schema, offline validation, client generation, and lazy database wrapper.
  - ESLint, Prettier, Vitest (20 unit tests), Playwright (Chromium client-shell smoke test), and `README.md`.
- **Known Limitations / Pending:**
  - **M0 Integration Review pending:** End-to-end client-to-server `/health` and Socket.IO handshake verification is deferred to the M0 integration review.
  - **No gameplay or auth yet:** Guest sessions, rooms, canvas drawing, match state machine, AI judging, Tailwind CSS styling, and live Supabase migrations are not yet implemented.
