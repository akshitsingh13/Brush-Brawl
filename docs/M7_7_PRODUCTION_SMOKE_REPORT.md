# M7.7 — Production Smoke-Test Report

- **Production URL:** `https://brush-brawl.vercel.app`
- **Deployment identifier:** `https://brush-brawl-jqcqi056w-akshit-singh-13.vercel.app` (M6 commit `f64ca95`)
- **Date of verification:** 2026-12-18
- **Browser & environment:** Two independent isolated Chromium contexts (plus a 3rd context for capacity rejection) via Chrome DevTools.
- **Database status (read-only check):** `npx prisma migrate status` confirmed all 4 migrations are applied on Supabase PostgreSQL (`db.rsoifmnfntkpstuhzesq.supabase.co:5432`).

---

## 1. Scenarios Tested & Observed Results

| Area | Scenario | Result | Notes |
|---|---|---|---|
| **Pre-release** | `GET /`, `GET /health`, env var presence, bundle secret check | **Passed** | `/health` returned `200`; zero secrets in `client/dist/`. |
| **A. Basic App** | Landing, guest creation (`ProdSmokeA`), refresh persistence, `How to Play`, `Settings` | **Passed** | `Try Demo` (M7.1) is **not present** on production yet (production runs M6 `f64ca95`). |
| **B. Room & Lobby** | Create room (`ZZDRRP`), join via `?code=`, approval, `Edit Profile` (`ProdSmokeA2`), lobby chat, 3rd-player `409` rejection | **Passed** | First join request expired cleanly at 30s; second succeeded. Profile edit and chat synced across both contexts. |
| **C. Full 2P Match & AI** | Round 1 (`rocket`, 60s), private canvases, both submit, reveal, real NVIDIA evaluation, Round 2 (`octopus`) | **Partial / Stalled** | Both entered Round 1 with `rocket`. Context B saw Reveal (`The Art Master is judging`), while **Context A missed the `round:reveal` event** (stuck at `0s`) and AI judging stalled >45s without resolving scores to UI; after reload, `GET .../artifact` stayed pending and Round 2 appeared ~60s+ later as Context B left. |
| **D. Cleanup** | `Leave Game` by Context B, closed isolated contexts | **Passed** | No manual DB edits or destructive tests performed. |

---

## 2. Known Limitations & Remaining Release Blockers

1. **Vercel serverless + in-memory Socket.IO limitation (Release Blocker for live multiplayer):** Confirmed in production — separate function instances and serverless lifecycle cause missed room broadcasts (`round:reveal`) and stalled async evaluation/timer progression. **Recommendation from M7.6 stands:** migrate Express + Socket.IO backend to a persistent single-node WebSocket host (e.g., Fly.io / Render / Railway) before unrestricted public multiplayer launch.
2. **NVIDIA developer prototyping endpoint (`integrate.api.nvidia.com/v1`):** Rate-limited (~40 RPM) and non-commercial prototyping only; not licensed for commercial production.
3. **M7.1 Demo Mode not yet deployed:** Production still runs M6 `f64ca95` (local M7.1–M7.7 changes are uncommitted/undeployed awaiting approval).
4. **M7.5 external user testing & M7.4 non-Chromium browsers (Firefox/Safari/Edge):** Still pending.
