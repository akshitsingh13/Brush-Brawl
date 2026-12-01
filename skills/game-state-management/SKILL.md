---
name: game-state-management
description: Implement Draw Battle's server-authoritative room and match lifecycle, round timers, countdowns, submissions, evaluation transitions, scoring, Sudden Death and rematches.
---

# Game State Management Skill

## Purpose

Implement the rules and lifecycle of a Draw Battle match as explicit server-owned state transitions. The client displays the state and requests actions; it does not decide official game outcomes.

## Read before working

- `AGENTS.md`
- `GAME_RULES.md` — authoritative player-facing behaviour
- `ARCHITECTURE.md` — lifecycle and technical design
- `PRD.md`
- `IMPLEMENTATION_PLAN.md`

## Responsibilities

- Room and lobby lifecycle
- Player readiness
- Host permissions relevant to starting/configuring a match
- Countdown and round timers
- Word selection
- Round start and end
- Drawing submission and locking
- Reveal and evaluation lifecycle
- Round and cumulative scoring
- Sudden Death
- Match completion and rematch
- Disconnect and interrupted-match handling

## State-machine principles

- Represent lifecycle states explicitly; avoid scattered booleans that allow impossible combinations.
- Keep transitions in a focused game/match service.
- Define allowed transitions and reject invalid transitions.
- The server owns authoritative state and timestamps.
- Clients receive state updates and render them; they cannot directly advance the match.
- Make transitions idempotent where retries or duplicate socket events are possible.
- Persist important transitions and checkpoints according to `ARCHITECTURE.md`.

The documented match lifecycle is:

`LOBBY → COUNTDOWN → ROUND_ACTIVE → EVALUATING → ROUND_RESULT`

After regular rounds, proceed to `MATCH_COMPLETED` if there is a winner, or `SUDDEN_DEATH` if the totals are tied. Sudden Death continues until a round produces a decisive result.

## Implementation rules

### 1. Lobby and readiness

- Enforce a maximum of two active players.
- Enforce host permissions on the server.
- Start only when the required players are present and ready.
- Apply the exact ready-reset and host-settings behaviour from `GAME_RULES.md`.
- Keep room expiry and departure behaviour aligned with the documented rules.

### 2. Countdown and timer

- Use server-controlled start and end timestamps.
- Clients may display a countdown, but must not decide when the round starts or ends.
- Handle delayed events and reconnecting clients using authoritative timestamps.
- Cancel/reset countdowns only under the conditions defined in the game rules.
- Do not extend a round because a player refreshes or reconnects.

### 3. Word selection

- Select one word on the server from the approved word pool and difficulty.
- Give both players the same word for that round.
- Do not accept a client-selected word or client reroll.
- Keep word selection separate from presentation.

### 4. Submission and locking

- Accept a valid submission only from a current room player in the correct round state.
- Lock a player's drawing after submission.
- Prevent duplicate submissions from changing the accepted drawing.
- At timeout, apply the exact auto-submit policy in `GAME_RULES.md`.
- Apply the documented final synchronization flush policy.
- Preserve the accepted drawing and submission metadata.

### 5. Reveal and evaluation

- Do not reveal either drawing until both submissions are secured or the documented timeout policy has completed.
- Move to evaluation only once for a round.
- Keep AI evaluation status separate from final score application.
- Do not declare a winner while required evaluations remain unresolved.
- Handle provider failure by preserving state and following the documented retry path.
- Never invent scores or silently substitute a different evaluation method.

### 6. Scoring and match completion

- Apply the rubric and score limits defined in `GAME_RULES.md`.
- Apply each accepted evaluation to the score exactly once.
- Keep round scores and cumulative scores consistent.
- After regular rounds, determine the result using the documented tie/Sudden Death rule.
- Sudden Death must continue until a decisive round result.
- The server determines and persists the winner.
- The client must never submit an authoritative score or winner.

### 7. Rematch and interruption

- Follow the mutual rematch acceptance window and lobby return behaviour.
- Reset scores and use fresh words for a new match as specified.
- Handle player disconnects using the documented grace period and forfeit behaviour.
- On process interruption, recover from durable state where possible.
- If a match cannot be safely recovered, mark it interrupted rather than fabricating a result.

## Common mistakes to avoid

- Implementing the game as unrelated booleans.
- Allowing the browser to control the official timer.
- Accepting actions in the wrong state.
- Revealing one drawing earlier than the other.
- Applying an evaluation twice after a retry.
- Declaring a winner before both required evaluations finish.
- Forgetting Sudden Death.
- Resetting the match on reconnect.
- Treating an infrastructure failure as a player loss without a rule authorizing it.

## Testing checklist

- [ ] Invalid state transitions are rejected.
- [ ] Both players must meet readiness requirements.
- [ ] Countdown cancellation/reset follows the rules.
- [ ] Both players receive the same server-selected word.
- [ ] Timer expiry and early submission work.
- [ ] Submissions lock and cannot be altered.
- [ ] Reveal waits for both accepted submissions.
- [ ] Evaluation is triggered once per round.
- [ ] Duplicate evaluation results do not double-apply scores.
- [ ] Cumulative score is correct.
- [ ] Ties enter Sudden Death.
- [ ] Sudden Death continues until a decisive round.
- [ ] Rematch requires mutual acceptance and resets match data.
- [ ] Disconnect and recovery behaviour follows the rules.
- [ ] Interrupted matches never receive invented results.

## Completion criteria

A game-state task is complete only when every transition is server-authoritative, invalid actions are rejected, retries are safe, important state is persisted as designed and the lifecycle tests cover normal and failure paths.
