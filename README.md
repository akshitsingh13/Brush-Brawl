# Draw Battle

A real-time, 1v1 drawing game where two players receive the same secret prompt, race the clock to draw it, and let an AI judge compare the results.

**Live app:** https://brush-brawl.vercel.app

Use **Try Demo** on the landing page to explore a client-side, single-round preview. Demo opponents and scores are simulated; no account or live AI request is needed.

---

## Overview

Draw Battle (repository: **Brush-Brawl**) is a private-room drawing game built around short, competitive rounds. Players join using guest identities, draw independently, reveal their submissions together, and receive an AI-generated score.

### Match flow

1. **Join as a guest** — choose a display name and preset avatar. No account or password is required.
2. **Create or join a room** — the host shares a six-character room code or invite link. The host configures difficulty, number of rounds, and round duration.
3. **Get ready and draw** — both players receive the same secret word and draw on their own canvas before the server-controlled deadline. Opponents cannot see live strokes.
4. **Reveal and evaluate** — submissions are revealed together and evaluated using a fixed 100-point rubric.
5. **Complete the match** — scores accumulate across rounds. Ties continue into Sudden Death; after the match, players can download drawings, react, request a rematch, or return to the lobby.

## Features

### Drawing experience
- HTML Canvas-based drawing engine with pointer and touch input.
- Brush, eraser, color and opacity controls.
- Line, rectangle, and circle tools.
- Undo/redo history, zoom and pan, and keyboard shortcuts.
- Export clean 1200 × 900 PNG images without UI overlays or the grid.

### Multiplayer
- Private rooms with shareable invite links and host approval for join requests.
- Server-authoritative match state, deadlines, submissions, and scoring.
- In-progress strokes remain private; both drawings are revealed together.
- Reconnection support with a disconnect grace period and state recovery.
- Duplicate-tab protection for guest sessions.
- Rematches, lobby chat, and live emoji reactions.

### AI evaluation
- Server-side vision-language evaluation through a provider-independent `DrawingJudge` interface.
- Fixed 100-point rubric:
  - Recognizability: **0–40**
  - Key visual features: **0–30**
  - Relevance: **0–15**
  - Completeness: **0–15**
- Blank drawings are scored deterministically without an AI request.
- Durable evaluation records, bounded retries, and manual retry handling.

### Demo, accessibility, and preferences
- Solo demo mode with clearly disclosed simulated opponent and scoring.
- Light, dark, and system themes.
- Adjustable text size, sound and music preferences.
- Keyboard navigation and reduced-motion support.
- In-app How to Play guide.

---

## Tech Stack

| Area | Technologies |
| --- | --- |
| Frontend | React 19, Vite 8, TypeScript |
| Styling and drawing | Tailwind CSS 4, HTML Canvas API |
| Realtime communication | Socket.IO 4 |
| Backend | Node.js 24, Express 5, TypeScript |
| Shared contracts | npm workspaces, Zod 4 |
| Database | Supabase PostgreSQL |
| ORM | Prisma 7 with `@prisma/adapter-pg` and `pg` |
| AI judge | NVIDIA Nemotron 3.5 Super VL through an OpenAI-compatible API |
| Tests and tooling | Vitest 5, Playwright, ESLint 10, Prettier 3, TypeScript |

## Architecture

The codebase is an npm-workspaces monorepo with three main workspaces:

- **`client/`** — React application, drawing interface, and Socket.IO client.
- **`server/`** — Express API, Socket.IO server, authoritative game logic, persistence, and AI evaluation.
- **`shared/`** — shared Zod schemas, constants, and typed event contracts.

The backend is organized as a modular monolith. The server owns room membership, match timers, submission deadlines, canonical drawing rendering, evaluation, scoring, and recovery. PostgreSQL stores durable game and evaluation data.

```mermaid
flowchart LR
  Browser["Browser: React + Vite + Canvas"]
  API["Express API"]
  Socket["Socket.IO"]
  Services["Game and domain services"]
  DB[("Supabase PostgreSQL")]
  AI["AI drawing judge"]
  Shared["@draw-battle/shared"]

  Browser -->|HTTPS and cookies| API
  Browser <-->|Realtime events| Socket
  API --> Services
  Socket --> Services
  Services --> DB
  Services --> AI
  Shared -.-> Browser
  Shared -.-> API
  Shared -.-> Socket
```

## Run Locally

### Requirements

- Node.js **24.x**
- npm **11.x**
- A Supabase PostgreSQL project (or a local PostgreSQL database for development and testing)

### 1. Clone the repository

```bash
git clone https://github.com/akshitsingh13/Brush-Brawl.git
cd Brush-Brawl
npm install
```

### 2. Configure environment variables

Copy the example file:

```bash
cp .env.example .env
```

Fill in the values required for your environment. See the table below. Keep real credentials in your local `.env` file and never commit them.

### 3. Generate the Prisma client and apply migrations

```bash
npm run db:generate
npx prisma migrate deploy
```

For schema development against a development database, `npx prisma migrate dev` is available. Do not run development migrations or `prisma db push` against production.

### 4. Build shared contracts and start the app

```bash
npm run -w @draw-battle/shared build
npm run dev
```

The development command starts both applications:

- Frontend: http://localhost:5173
- Backend: http://localhost:3001

## Environment Variables

The repository includes an `.env.example` template.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | No | Runtime mode: `development`, `test`, or `production`. |
| `PORT` | No | HTTP and Socket.IO server port; defaults to `3001`. |
| `CLIENT_ORIGIN` | No | Frontend origin allowed by the server; defaults to `http://localhost:5173`. |
| `DATABASE_URL` | For database access | Pooled PostgreSQL connection string used at runtime. |
| `DIRECT_URL` | For migrations | Direct PostgreSQL connection string used by Prisma CLI. |
| `TEST_DATABASE_URL` | For opt-in DB tests | Isolated PostgreSQL database for integration tests. It does not fall back to `DATABASE_URL`. |
| `AI_PROVIDER` | No | AI provider selection: `nvidia` or `disabled`. |
| `AI_MODEL` | No | Model identifier; defaults to the configured NVIDIA Nemotron model. |
| `NVIDIA_API_KEY` | When using NVIDIA | Server-only API key. |
| `NVIDIA_BASE_URL` | No | OpenAI-compatible provider base URL. |

Never prefix server-side provider secrets with `VITE_`; that would expose them to the browser bundle.

## Useful Commands

Run these from the repository root:

| Command | Description |
| --- | --- |
| `npm run dev` | Start the frontend and backend development servers. |
| `npm run build` | Generate Prisma Client and build shared, client, and server workspaces. |
| `npm run typecheck` | Type-check all workspaces. |
| `npm test` | Run Vitest unit and integration suites. |
| `npm run test:e2e` | Run Playwright end-to-end tests. |
| `npm run lint` | Run ESLint. |
| `npm run format` | Format supported files with Prettier. |
| `npm run format:check` | Check formatting without writing changes. |
| `npm run db:generate` | Generate the Prisma client. |
| `npm run db:validate` | Validate the Prisma schema. |

For Playwright, install Chromium once with:

```bash
npx playwright install chromium
```

## Testing

The project has unit, integration, and browser-based end-to-end tests:

- **Vitest** covers shared contracts, drawing behavior, backend services, match lifecycle, evaluation, retries, and recovery.
- **Playwright** covers browser flows including guest entry, demo mode, lobby interactions, drawing, match lifecycle, responsive behavior, and accessibility-related scenarios.
- PostgreSQL integration tests require an explicitly configured `TEST_DATABASE_URL`.

Test results change as the code evolves; run the commands above against your checkout for the current verification status.

## Deployment

The application is configured for **Vercel** using `vercel.json`, with the frontend and backend deployed as separate services. The database is **Supabase PostgreSQL**.

**Important multiplayer limitation:** the current backend uses in-process state for parts of Socket.IO room broadcasting and match timers. Vercel serverless functions can run across separate instances, so in-memory state is not shared reliably between them. Production smoke checks have exercised core routes and selected flows, but a complete two-player production match through final results has not been verified. Treat live multiplayer on the current serverless deployment as a known limitation, not as a guaranteed production-ready setup.

Other remaining work includes:
- Moving the realtime backend to a persistent host or a shared-state architecture.
- Completing full two-player production match verification.
- Validating a production-suitable AI provider and its service terms.
- Running Firefox and WebKit/Safari browser coverage.
- Performing external user testing and production load testing.

The NVIDIA integration endpoint currently configured for the AI judge is intended for development and prototyping; review provider terms and limits before using it commercially.

## Security Notes

- Guest session tokens are stored in HTTP-only cookies; the database stores token hashes.
- HTTP requests and Socket.IO payloads are validated with Zod.
- Room membership, host permissions, round ownership, and submission constraints are checked server-side.
- Provider credentials and internal stack traces are not sent to the client.
- Rate limits and payload bounds help protect room creation, lobby interactions, and drawing operations.

## Contributing

1. Fork the repository.
2. Create a focused branch for your change.
3. Install dependencies and configure local environment variables.
4. Run the relevant tests, type checks, and formatting checks.
5. Open a pull request describing the change and how it was verified.

Please do not commit credentials, local environment files, generated build artifacts, or private planning material.

## License

No `LICENSE` file is currently published. Unless a license is added, all rights are reserved by the repository owner.
