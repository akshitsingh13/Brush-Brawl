# M7.6 — Provider & Deployment Verification Report

- **Research & audit date:** 2026-12-18
- **Current production URL:** `https://brush-brawl.vercel.app`
- **Budget constraint:** ₹100–₹200/month maximum target (per `AGENTS.md`).

---

## 1. Current Production Architecture Audit

- **Frontend:** React + Vite SPA deployed on Vercel (`vercel.json` service `"frontend"` -> `client/dist`). Verified zero server secrets (`NVIDIA_API_KEY`, `DATABASE_URL`, `DIRECT_URL`, `nvapi-`) in `client/dist/`.
- **Backend:** Express + Socket.IO deployed as Vercel Service `"backend"` (`vercel.json` -> `server/vercel-bundle.mjs`, `/api/*`, `/health`, `/socket.io/*`).
- **Socket.IO client (`client/src/socket/socket.ts`):** Uses same-origin `io({ autoConnect: false, transports: ['websocket'] })` on hosted browsers.
- **Database:** Supabase PostgreSQL (`db.rsoifmnfntkpstuhzesq.supabase.co`) via Prisma 7 `@prisma/adapter-pg` + `pg.Pool` (`DATABASE_URL` at runtime; `DIRECT_URL` for Prisma CLI migrations).

### Critical Vercel + Socket.IO Risk Assessment
- Vercel Functions pin an accepted WebSocket to the accepting function instance, cap execution duration (typically 300s default/plan-dependent), and can route new HTTP/Socket connections to different instances (`vercel.com` WebSocket docs).
- Brush-Brawl stores room membership presence, match timers, countdowns, join requests, lobby chat, and rate-limit buckets in **process-local memory**.
- **Conclusion:** Passing `/health` or single-user Socket.IO handshakes on Vercel does **not** guarantee reliable two-player multiplayer across separate invocations/instances or long-lived matches.

---

## 2. Persistent Node.js Hosting Comparison (INR approx. @ ₹85/USD)

| Factor | **Render** | **Railway** | **Fly.io** |
|---|---|---|---|
| **Persistent Node + WebSockets** | Yes (native inbound WS on all tiers) | Yes (exempt from idle timeouts on always-on) | Yes (`[http_service]` native WS, no idle close) |
| **Free tier / Trial** | Free web service (750 hrs/mo), **sleeps after 15 min idle** (~1 min cold start) | 30-day $5 trial; Free tier sleeps after 5–10 min idle | $5/mo free usage credit (requires card; up to 3 machines) |
| **Paid / Always-On Minimum** | **Starter: $7/mo** (~₹595/mo) — 512 MB RAM, 0.5 vCPU, 5 GB workspace bandwidth | **Hobby: $5/mo** (~₹425/mo, includes $5 usage) — always-on | **`shared-cpu-1x` 256 MB: ~$2.19/mo** (~₹186/mo) or **512 MB: ~$3.69/mo** (~₹314/mo), covered by $5/mo allowance if card-verified |
| **Regions (India / Asia)** | **Singapore** (immutable after creation) | **Singapore** | **Mumbai (`bom`) / Singapore (`sin`)** |
| **Low-traffic portfolio est.** | ₹0 (accepting ~1m cold start) or ~₹595/mo always-on | ~₹425/mo (Hobby always-on) | ₹0/mo within $5 allowance (card required; ~₹186/mo nominal for 256 MB always-on) |
| **Small-group multiplayer est.** | ~₹595/mo (Starter) | ~₹425/mo (Hobby) | ₹0–₹314/mo (512 MB `shared-cpu-1x`) |

*Sources (checked 2026-12-18): Render Docs & Pricing (`render.com/docs/free`, `render.com/pricing`), Railway Docs (`docs.railway.com`), Fly.io Docs & Pricing (`fly.io/docs/about/pricing/`, `fly.io/docs/networking/app-services/`).*

---

## 3. Supabase PostgreSQL & NVIDIA AI Readiness

- **Supabase Free Tier:** 500 MB DB limit, ~200 shared Supavisor pooler connections, **pauses after 7 days of low DB activity** (manual dashboard unpause restores data). `pg.Pool` singleton in `server/src/database/prisma.ts` reuses connections cleanly on a single persistent Node process; `DIRECT_URL` is used only for `prisma migrate deploy` (4 migrations applied and verified up to date).
- **NVIDIA NIM (`integrate.api.nvidia.com/v1`):** Developer playground tier is **rate-limit governed (~40 RPM, no manual quota increases)** and explicitly restricted to **prototyping/testing, not commercial production** (`build.nvidia.com` / NVIDIA docs). Production use requires transitioning to a paid/partner per-token endpoint or NVAIE. **Unresolved:** Exact per-match token cost on a commercial partner endpoint is not yet finalized.

---

## 4. Local Multi-Room Load Baseline (`server/tests/m76LoadBaseline.test.ts`)

- **Test:** 10 concurrent rooms, 20 simultaneous WebSocket clients, 100 `drawing:batch` payloads (500 drawing operations) against Express + Socket.IO in a single Node process (mocked Prisma).
- **Observed results:** `durationMs = 72 ms`, `p50 = 4.95 ms`, `p95 = 10.97 ms`, `heapDelta = -0.82 MB`, `0` connection failures, `0` ack failures, clean `io.close()` / `httpServer.close()` shutdown.
- *Note:* Isolates Socket.IO + `DrawingStreamService` throughput; does not include real PostgreSQL or NVIDIA latency.

---

## 5. Architecture Options & Recommendation

- **Option A — Keep Vercel Functions as-is:** ₹0/mo, zero migration, **but unsafe for reliable multi-instance 2-player Socket.IO matches/timers**. Suitable only for single-instance demo/preview with documented limitations.
- **Option B (Recommended) — Hybrid Split:** Keep **frontend on Vercel** (₹0) + **PostgreSQL on Supabase** (₹0, noting 7-day pause) and move **Express + Socket.IO backend to a single persistent Node.js instance** (e.g., **Fly.io `shared-cpu-1x` Mumbai/Singapore** within the ₹100–₹200 budget if card verification is acceptable, or **Render Free** if ~1 min cold starts are acceptable for a portfolio demo, or **Railway Hobby / Render Starter** at ₹425–₹595/mo for zero-sleep always-on). Set `CLIENT_ORIGIN` + `VITE_API_URL` / `VITE_SOCKET_URL` (or Vercel rewrite proxy) and `sameSite: 'none'; Secure` cookies if cross-origin.
- **Option C — Full Serverless Rewrite (Redis + Durable Workflows):** Unnecessary complexity and cost for V1; explicitly out of scope per `AGENTS.md`.

### Unresolved Decisions Requiring Owner Approval
1. Approve hosting migration (**Fly.io** vs **Render Free** vs **Railway Hobby** vs keeping **Option A** with documented limitations).
2. Confirm AI provider arrangement for post-prototyping production beyond NVIDIA's free prototyping endpoint.
