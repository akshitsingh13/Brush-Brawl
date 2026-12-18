# Testing and Verification Report — Draw Battle

- **Last Updated:** 2026-12-18
- **Deployment Target:** `https://brush-brawl.vercel.app` (`https://brush-brawl-8nk5gd9ae-akshit-singh-13.vercel.app`)
- **Code Revision:** Commit `f64ca95` + local M7.1–M7.8 working tree

---

## 1. Automated Verification (Pre-Deployment Local Run)

| Check | Command | Result | Exact Scope & Notes |
| --- | --- | --- | --- |
| **Vitest** | `npm test` | **83 files passed (491 tests passed)**, 2 files skipped (8 tests skipped) | Covers `shared/tests/`, `client/tests/`, `server/tests/` (state machine, Zod schemas, atomic evaluation claims, fencing, security, demo mode, load baseline). `m56bPostgresIntegration.test.ts` and `m56ePostgresConcurrencyAndRecovery.test.ts` skipped because `TEST_DATABASE_URL` was unset. |
| **Playwright E2E** | `npm run test:e2e` | **39 passed** (`1.1m`) | Chromium only (`tests/e2e/`). Covers two-context multiplayer match lifecycle, lobby/profile/capacity, drawing engine, demo mode, responsive viewports (`320×568` to `1920×1080`), accessibility, recovery, and failure handling (mocked AI server). |
| **TypeScript** | `npm run typecheck` | **Passed** | `prisma generate`, `@draw-battle/shared`, `@draw-battle/client`, `@draw-battle/server`. |
| **Prettier** | `npm run format:check` | **Passed** | All matched repository files. |
| **Build** | `npm run build` | **Passed** | `prisma generate`, `shared`, `client` (`dist/assets/index-CVInPmnH.js`), `server`. |
| **ESLint (source)** | `npx eslint . --ignore-pattern server/vercel-bundle.mjs` | **Passed** (`0` errors, `0` warnings) | Excludes the untracked Vercel build output artifact. |
| **ESLint (full)** | `npm run lint` | **Failed** (`96` `no-undef` errors) | All 96 errors are inside the untracked generated bundle `server/vercel-bundle.mjs`. |
| **Diff / Whitespace** | `git diff --check` | **Passed** | Clean. |
| **Prisma Status** | `npx prisma migrate status` | **Passed** | `4` migrations found in `prisma/migrations`; database schema is up to date. |

---

## 2. Local Manual Verification (Historical M6 / M7 Milestones)

- **M6.1–M6.7 & M7.1:** Verified locally in two independent Chromium browser contexts against local Node + Vite + Supabase PostgreSQL (`NextRoundCountdown`, reactions, rematch, return-to-lobby, profile editing, theme/audio preferences, How to Play, and Try Demo).
- **M5.6E PostgreSQL Integration:** Previously verified (`8/8` integration tests passed) against an isolated local Docker PostgreSQL 16.16 instance when `TEST_DATABASE_URL` was configured.

---

## 3. Production Smoke Tests (`https://brush-brawl.vercel.app`)

Executed on **2026-12-18** against deployment `brush-brawl-8nk5gd9ae-akshit-singh-13.vercel.app` using `curl` and two isolated Chromium browser contexts (no live AI-judged multiplayer round was started):

| Scenario | Status | Observed Evidence |
| --- | --- | --- |
| `GET /health` & `GET /` | **Passed** | Both returned `HTTP/2 200`; `/health` returned `{"status":"ok","service":"draw-battle-server",...}`. |
| Landing Page & Assets | **Passed** | `index-CVInPmnH.js`, `index-BcUJ863s.css`, `/api/guest/session` returned `200`; `0` console errors, `0` failed requests. |
| Guest Creation & Refresh Restore | **Passed** | `POST /api/guest` (`201`) created `SmokeTestA`; reload restored identity via `/api/guest/session` & `/api/rooms/current` (`200`). |
| How to Play & Settings Modals | **Passed** | Both dialogs opened and closed cleanly. |
| Try Demo End-to-End | **Passed** | Disclosure shown; drew & submitted `snowman`; simulated results (`60/100` vs `95/100`) displayed; **Play Demo Again** reset canvas (`backpack`); **Exit Demo** returned cleanly. |
| Room Creation, Join Request & Lobby Socket.IO | **Passed (with note)** | `SmokeTestA` created room `967ZLR` (`● Live Sync`). `SmokeTestB` sent join requests (`POST /api/rooms/join` `201`) that appeared in real time on `SmokeTestA` via Socket.IO and expired cleanly at 30s. |

---

## 4. Untested or Partially Verified Scenarios

1. **Full 2-Player Production Match Through Results:** **Not verified** on the latest M7.1–M7.4 deployment. Earlier M7.7 testing on `f64ca95` (room `ZZDRRP`) stalled/delayed during Round 1 due to a retryable Player 1 evaluation failure (`~41s` total delay) and Socket.IO reconnect churn across Vercel serverless instances.
2. **Expired Join-Request UI Interaction:** During production smoke testing, expired (`0s`) join requests remained visible in the host list and automated `Approve` / `Leave Room` clicks timed out waiting for element stability during 1s countdown re-renders.
3. **Cross-Browser Coverage:** Firefox and WebKit/Safari Playwright suites have not been executed.
4. **M7.5 External User Testing:** Intentionally deferred (`docs/EXTERNAL_USER_TESTING.md` prepared, external sessions not yet run).
5. **Production Load & Multi-Instance Testing:** Outstanding.
