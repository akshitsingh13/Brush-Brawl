# Portfolio Case Study — Draw Battle (Brush-Brawl)

- **Live Deployment:** [https://brush-brawl.vercel.app](https://brush-brawl.vercel.app)
- **Type:** Full-Stack Real-Time Multiplayer Web Application (1v1 Private-Room Drawing Game)
- **Stack:** React 19, Vite 8, TypeScript, Tailwind CSS 4, HTML Canvas API, Node.js, Express 5, Socket.IO 4, Zod 4, Prisma 7, Supabase PostgreSQL, NVIDIA Nemotron VL, Vitest, Playwright

---

## 1. Problem & Product Concept

Browser-based drawing games often require account sign-ups, suffer from laggy or resolution-dependent canvases, or rely on fragile client-side timers. **Draw Battle** was built as a spontaneous, zero-account **1v1 private-room drawing duel**: two friends open a link, draw the same secret word against a shared clock, reveal their artwork simultaneously, and receive structured AI-judged scores out of 100 across a 3- or 5-round match (with Sudden Death tiebreakers).

For visitors without a second player handy, a client-side **Try Demo** mode reuses the exact same drawing engine with a simulated opponent and simulated scoring, clearly disclosed so no live AI quota is spent.

---

## 2. What Was Built

- **Framework-Independent Canvas Engine (`client/src/features/drawing/canvas/`):** Supports pointer/touch input, DPR-aware rendering, brush/eraser/shape tools, undo/redo history, zoom/pan, normalized coordinate storage, operation batching, and clean 1200×900 PNG export.
- **Private Rooms & Guest Sessions (`server/src/modules/guests/`, `rooms/`):** Ephemeral `HttpOnly` cookie sessions (SHA-256 hashed in PostgreSQL), 6-character room codes, host-approved join requests with 30s expiry, single-active-socket enforcement per guest, and 30s disconnect grace recovery.
- **Server-Authoritative Match Engine (`server/src/modules/match/`):** Explicit state machine (`LOBBY → COUNTDOWN → ROUND_ACTIVE → EVALUATING → ROUND_RESULT → SUDDEN_DEATH / MATCH_COMPLETED`) with PostgreSQL persistence, idempotent score application, rematch recovery, and return-to-lobby cleanup.
- **Durable AI Judging Pipeline (`server/src/modules/ai-judge/`):** Provider-independent `DrawingJudge` contract backed by NVIDIA Nemotron 3.5 Super VL (`nvidia/nemotron-3.5-super-vl-120b-a12b`), enforcing a 4-category 100-point rubric, deterministic zero-scoring for blank drawings, Zod output validation, and PostgreSQL-persisted evaluation attempts.
- **Automated Verification:** 491 Vitest unit/integration tests and 39 Playwright Chromium E2E tests covering two-context multiplayer, failure/recovery paths, security boundaries, and responsive viewports.

---

## 3. Key Engineering Challenges & Technical Decisions

1. **Preventing Duplicate AI Scoring & Race Conditions:**
   - *Decision:* Modeled per-submission `Evaluation` rows in PostgreSQL with an atomic `claimEvaluationAttempt()` conditional update, `attemptToken` fencing, and a 45-second `leaseExpiresAt`. An in-process `EvaluationConcurrencyLimiter` semaphore is acquired *before* claiming so leases do not tick while queued, and provider HTTP calls run strictly outside database transactions.
2. **Keeping Drawing Input Instant While Syncing Reliably:**
   - *Decision:* Decoupled the HTML Canvas engine from React state and batched normalized drawing operations with monotonic sequence numbers and periodic 50-op snapshots, allowing instant local rendering and deterministic recovery after refresh or reconnect.
3. **Separating Client Demo from Live Authority:**
   - *Decision:* Reused the production `DrawingEngine` and `DrawingWorkspace` in Demo Mode while isolating simulated opponent strokes and heuristic scoring in `client/src/features/demo/` so live match state, guest sessions, and NVIDIA API calls are never touched.
4. **Honest Deployment Trade-Offs Under Budget Constraints:**
   - *Decision:* Deployed both frontend and backend to Vercel for zero-cost portfolio hosting while documenting the exact architectural limitation: stateless Vercel serverless functions conflict with in-memory Socket.IO rooms and timers, making a persistent single-node WebSocket host the clear next step for unrestricted multiplayer.

---

## 4. Limitations & Next Improvements

- **Hosting Migration (Deferred):** Move Express + Socket.IO from Vercel Functions to a persistent Node.js host (Fly.io / Render / Railway) so all room sockets and timers share one process.
- **Production Multiplayer & Cross-Browser Verification:** Complete a full 2-player production match verification after persistent hosting, resolve the expired join-request UI re-render issue, and extend Playwright coverage to Firefox and WebKit.
- **Commercial AI Provider & External Testing:** Replace the prototyping NVIDIA endpoint for commercial scale and complete deferred M7.5 external user testing.
