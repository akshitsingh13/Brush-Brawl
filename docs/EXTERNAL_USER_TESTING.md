# External User Testing Guide & Feedback Report (M7.5)

> **Status:** Prepared — **Pending real external participant sessions (3–5 participants).**
>
> **Rule:** Never record simulated or fabricated participant sessions here.

---

## 1. Facilitator Setup Checklist

- Start the application in a clean non-production test environment (do not expose `.env` credentials or use production data).
- Confirm before inviting testers:
  - Landing page and **Demo Mode** (`Try Demo`) load cleanly.
  - Two separate browsers/devices can create a room, join with a room code, ready up, and complete a full multiplayer match.
  - AI judging (configured test or live-test key), results, reactions, rematch, and return-to-lobby work without developer tools.
- Do **not** walk testers through individual buttons; observe where they hesitate or ask for help.

---

## 2. Short Testing Guide (Share with Participants)

Welcome to **Brush-Brawl**, a 1v1 private-room drawing battle. Please try these four tasks on your own and think aloud if anything feels unclear:

1. **Task A — Explore & Try Demo:** Open the app, tell us what you think it does, find **Demo Mode**, and play one demo round to completion. Tell us which parts are simulated.
2. **Task B — Start a Private Match:** Create a private room and share the room code with your partner (or join your partner's room from your device), get ready, and start a match.
3. **Task C — Draw, Submit & Read Results:** Draw the target word using the tools before time runs out, submit your drawing, and review both drawings and scores once revealed.
4. **Task D — Continue Playing:** Follow the transition into the next round, try reactions or chat, and test **Play Again** (rematch) or returning to the lobby.

---

## 3. Structured Observation & Feedback Template

Duplicate this block for each anonymous participant (`P1`–`P5`). Do not record personal emails, credentials, or private chat contents.

### Participant `P1` *(Template — Pending)*
- **Device & Browser:** *(e.g. Windows 11 / Chrome 131, iPhone 15 / Safari)*
- **Tasks Attempted / Completed:** Task A [ ] · Task B [ ] · Task C [ ] · Task D [ ]
- **Completed full match without facilitator help?** Yes / No
- **Points of hesitation or confusion:**
- **Unexpected behavior or errors:**
- **Features hard to discover:**
- **Positive feedback:**
- **Suggestions / feature requests:**

---

## 4. Prioritized Findings & Fixes *(Pending Sessions)*

| ID | Priority (`P0`–`P3`) | Category (`Defect` / `Usability` / `Feature Request` / `Preference`) | Summary | Action / Status |
|---|---|---|---|---|
| — | — | — | *Awaiting external sessions* | Pending |

### Priority Definitions
- **P0:** Security, privacy, data loss, or game-breaking defect (must fix before launch).
- **P1:** Blocks a core player journey or causes serious confusion (fix in M7.5).
- **P2:** Significant usability issue with a workaround (document & prioritize).
- **P3:** Minor polish or subjective preference (document; do not expand V1 scope).
