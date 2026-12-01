---
name: realtime-multiplayer
description: Implement Draw Battle's Socket.IO communication, private rooms, presence, lobby updates, chat, reactions, drawing synchronization and reconnection. Use whenever changing realtime client/server behaviour.
---

# Realtime Multiplayer Skill

## Purpose

Build reliable real-time communication for two players in a private Draw Battle room. The server is authoritative for identity, room membership and match state. Socket events are untrusted input and must be validated and authorized.

## Read before working

- `AGENTS.md`
- `GAME_RULES.md`
- `ARCHITECTURE.md`
- `PRD.md`
- Relevant shared event and schema definitions

## Responsibilities

- Socket.IO connection lifecycle
- Guest-session socket authentication
- Room join/leave and player presence
- Lobby readiness and host updates
- Chat and preset messages
- Reactions
- Drawing operation synchronization
- Disconnect grace period and reconnection
- Event validation, authorization and idempotency

## Core principles

### 1. Server authority

- The server decides who is in a room and what role each player has.
- The server decides readiness, countdown, timer, submissions, scores and match transitions.
- Never trust a client-provided player ID, host status, score, winner or remaining time.
- Derive identity from the authenticated socket session.
- Check current room membership and permissions for every event.

### 2. Event contracts

- Keep event names and payload types in the shared contract layer.
- Validate incoming payloads at runtime with the project's approved schema validation approach.
- Keep event handlers small; delegate business rules to the relevant service.
- Return or emit consistent success/error acknowledgements where the architecture defines them.
- Do not leak internal exceptions, secrets or private data to clients.
- Version or deliberately migrate event contracts when a breaking change is necessary.

### 3. Room privacy

- A room is private and contains at most two active players.
- Only authorized members may receive room events.
- Do not add public matchmaking, spectators or additional player slots in V1.
- Do not broadcast a player's in-progress drawing to the opponent.
- Reveal drawing data only at the server-authorized reveal stage.

### 4. Ordering and duplicate delivery

- Assume clients may retry and events may be duplicated, delayed or arrive after a state transition.
- Use operation sequence numbers for drawing synchronization.
- Reject or safely ignore stale and duplicate operations.
- Make important actions idempotent where possible, especially ready changes, submissions and score-affecting transitions.
- Do not assume transport delivery alone guarantees durable persistence.

### 5. Drawing synchronization

- Keep local drawing immediate and independent of network round trips.
- Batch drawing operations according to the architecture.
- Use normalized coordinates and sequence numbers.
- Support snapshots/checkpoints and replay from the last acknowledged sequence.
- Follow autosync, retry and final submission-flush rules in `GAME_RULES.md`.
- Preserve local data if the connection drops.
- Do not send the opponent private drawing events before reveal.

### 6. Disconnect and reconnect

- Follow the documented 30-second disconnect grace period.
- The server controls the grace-period deadline and match consequences.
- On reconnect, authenticate the guest again and verify room membership.
- Restore only the state that player is authorized to see.
- Restore the current round, timer information, submission status and their own drawing as permitted by the architecture.
- Do not restart a timer merely because a client reconnects.
- Handle browser refresh and duplicate tabs according to `GAME_RULES.md`.

### 7. Security and resource limits

- Authenticate sockets using the guest session mechanism in `ARCHITECTURE.md`.
- Validate all event payloads and enforce size/rate limits.
- Prevent room enumeration and unauthorized room actions.
- Rate-limit chat and abuse-prone events.
- Do not log session tokens or unnecessary user content.
- Do not introduce Redis, brokers or multi-instance scaling in V1 without an explicit architecture decision.

## Common mistakes to avoid

- Trusting a room ID supplied by the client without checking membership.
- Broadcasting all socket events to every connected client.
- Treating a socket ID as a permanent player identity.
- Trusting client timers or score updates.
- Assuming a reconnect means a new match.
- Applying duplicate submissions or score changes twice.
- Sending in-progress drawings to the opponent.
- Emitting every pointer sample without batching or limits.
- Keeping critical match state only in the browser.

## Testing checklist

- [ ] Two independent browser contexts can join the same private room.
- [ ] A third client cannot join a full room.
- [ ] Non-members cannot subscribe to or modify room state.
- [ ] Host-only actions reject non-host players.
- [ ] Invalid and oversized event payloads are rejected.
- [ ] Duplicate and stale events do not corrupt state.
- [ ] Chat limits and cooldowns are enforced server-side.
- [ ] Drawing operations preserve sequence and ordering.
- [ ] A disconnect triggers the documented grace period.
- [ ] Reconnection restores authorized state without resetting the timer.
- [ ] Private drawings remain hidden until reveal.
- [ ] Room closure and player departure follow the game rules.

## Completion criteria

A realtime task is complete only when authorization is enforced on the server, event contracts are validated, duplicate/reconnect cases are handled, private data remains private and the relevant two-client tests pass.
