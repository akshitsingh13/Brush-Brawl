# Demo Video Recording Plan — Draw Battle (Brush-Brawl)

- **Target Duration:** 3–5 minutes
- **Live URL:** `https://brush-brawl.vercel.app`
- **Status:** Script & capture plan only — **video has not been recorded yet and screenshots are not yet captured.**

---

## Recording Goal

Present Draw Battle clearly to developers and recruiters by demonstrating:
1. Smooth, immediate gameplay via **Try Demo** (clearly labeled as client-side simulated).
2. Real full-stack multiplayer architecture (when demonstrated locally or on a persistent host).
3. Genuine engineering depth: server-authoritative state, durable PostgreSQL evaluation fencing, and honest architectural trade-offs.

---

## 3–5 Minute Recording Sequence

| Time | Segment | What to Show on Screen | Key Talking Points |
| --- | --- | --- | --- |
| **0:00 – 0:30** | **1. Introduction** | Landing page (`https://brush-brawl.vercel.app`) | Introduce Draw Battle: a zero-account, 1v1 private-room drawing game with simultaneous reveal and AI-judged scoring. |
| **0:30 – 1:00** | **2. Try Demo & Disclosure** | Click **Try Demo**, show disclosure screen | Point out the explicit disclosure: Demo Mode runs 100% client-side with a simulated opponent and simulated scoring (no real AI API calls or saved match history). |
| **1:00 – 1:50** | **3. Drawing Engine & Demo Round** | Pick difficulty, start round, draw using brush/colors/shapes/undo, click **Submit Drawing** | Highlight the framework-independent HTML Canvas engine: smooth pointer strokes, normalized coordinates, undo/redo, and clean 1200×900 export. |
| **1:50 – 2:20** | **4. Simulated Results & Replay** | Show **Simulated Demo Results**, **Play Demo Again**, **Exit Demo** | Show the 4-category 100-point rubric breakdown (Recognizability 40, Key Features 30, Relevance 15, Completeness 15) and clean reset on replay/exit. |
| **2:20 – 3:10** | **5. Private Room & Multiplayer Flow** | *(Use local two-browser setup if demonstrating full AI match, or show live room creation + join request on Vercel)* | Show guest creation (`HttpOnly` cookie), 6-character room code, host-approved join request, lobby chat, and real-time Socket.IO sync. **Note:** Explicitly distinguish the simulated demo from the real Express + Socket.IO + PostgreSQL + NVIDIA multiplayer flow. |
| **3:10 – 4:05** | **6. Architecture & Engineering Highlights** | Show `docs/ARCHITECTURE.md` Mermaid diagrams or brief code walkthrough (`evaluation.service.ts`, `shared/`) | Explain: shared Zod contracts across monorepo workspaces, server-authoritative match state machine, atomic `attemptToken` lease fencing for AI judging, and 491 Vitest + 39 Playwright tests. |
| **4:05 – 4:40** | **7. Honest Limitations & Next Steps** | Show `README.md` Known Limitations / `docs/M7_6_DEPLOYMENT_DECISION.md` | Explain why Vercel serverless + in-memory Socket.IO limits multi-instance production matches, why migrating the backend to a persistent Node.js host is the next step, and note deferred M7.5 external user testing. |

---

## Visual Assets Still Needed

Before publishing the portfolio video or updating `README.md` placeholders, capture and store:

1. `docs/screenshots/01-landing.png` — Landing & Guest Entry screen
2. `docs/screenshots/02-lobby.png` — Private Room Lobby with 2 players & host settings
3. `docs/screenshots/03-drawing-workspace.png` — Active Drawing Workspace with tools & timer
4. `docs/screenshots/04-reveal-results.png` — Simultaneous Reveal & AI Rubric Breakdown
5. `docs/screenshots/05-demo-results.png` — Simulated Demo Results screen
6. Screen recording (`3–5 min`, 1080p, 30/60fps, clean browser zoom, no dev credentials visible).
