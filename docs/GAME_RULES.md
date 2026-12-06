Draw Battle --- Game Rules
Document: GAME_RULES.md
Version: 1.0
Status: Finalized baseline for V1
Product: Draw Battle --- a casual 1v1 drawing game for friends
This document defines gameplay rules and in-room behaviour. Product
goals, audience, launch scope and product-level requirements live in
PRD.md. Technical architecture and implementation choices belong in
a separate architecture document.

1. Game overview
Draw Battle is a two-player game. Both players receive the same word and
draw it independently before the timer expires. They cannot see each
other's drawing during the round. At the end, both drawings are revealed
together and an AI evaluator scores them. The player with the higher
cumulative score wins.

The intended experience is spontaneous, social and light-hearted:
friends should be able to create or join a private room and play without
accounts or lengthy setup.
2. Players, identity and access
2.1 Player count
- V1 supports exactly two active players per room/match.
- No spectators or public matchmaking in V1.
- A room has a host and one other player.
2.2 Guest identity
- No registration, login or account is required.
- A player enters a username and selects a preset avatar.
- Username rules: 3--16 characters; letters, numbers and underscores
  only.
- Usernames must be unique within a room, case-insensitively; preserve
  the entered casing for display.
- A username can be edited only while in the lobby.
- Remember the guest's username and avatar on the same device for
  future visits where browser storage remains available. This is a
  local convenience, not an account or cross-device identity.
- No unlockable avatars, cosmetics, badges or titles in V1.
2.3 Creating and joining rooms
- A player can create a private room and invite a friend using either
  a room code or a shareable invitation link.
- A normal visitor flow is: landing page → Play Now → Create Room /
  Join Room.
- An invite link should take the invited player directly to the
  room-joining experience.
- Joining requires a room code or valid invitation link and a
  username; the host must approve a join request.
- A join request expires after 30 seconds if not approved.
- A rejected player may be subject to a 2-minute cooldown; this is a
  proposed rule to confirm during implementation.
- Room codes are six alphanumeric characters, case-insensitive,
  excluding visually ambiguous characters O, 0, I and 1.
- A room code must be unique among active rooms.
- The host may regenerate the room code in the lobby. Regeneration
  invalidates the old code immediately; current room members remain in
  the room.
- Room access is controlled by the host. New players cannot join
  during an active match. The host may enable joining again after the
  match returns to the lobby.
- Public rooms and stranger matchmaking are out of scope for V1.
2.4 Host controls
- The host configures the room and match settings while in the lobby.
- The host may kick a player while in the lobby, but not during a
  match.
- If a kicked player was Ready, the remaining player's Ready state
  resets.
- The host may manually transfer host privileges in the lobby; the
  receiving player must confirm.
- If the host leaves, host privileges transfer to the other player.
- If the host disconnects temporarily, host privileges may transfer
  temporarily; if they do not reconnect within the 30-second grace
  period, the transfer becomes permanent. If they reconnect within the
  grace period, host privileges return to them.
- Only the host may change room settings. Changing settings after both
  players are Ready resets both Ready states.
2.5 Room lifecycle
- A lobby expires after 15 minutes of inactivity.
- Activity that resets the lobby inactivity timer: player join/leave,
  Ready-state changes, host settings changes and room-access changes.
- The inactivity timer is suspended while a match is active.
- If both players leave, the room closes immediately, its code is
  invalidated and temporary room data is cleaned up.
- If one player leaves the waiting lobby, the room remains open and
  the slot becomes available.
- A player slot may be filled before the first round begins. Once a
  match has started, a disconnected player cannot be replaced.
- If a player disconnects before the match starts and does not return
  within 30 seconds, their slot may be filled.
3. Match setup
3.1 Host-configurable settings
The host chooses: - Difficulty: Easy, Medium or Hard. - Number of
regular rounds: 3 or 5. - Round timer: 30--300 seconds.

The selected timer applies to every regular round and every Sudden Death
round. The server controls the timer; players cannot pause or extend it.
3.2 Ready state and countdown
- Both players must be Ready before a match starts.
- A synchronized 5-second countdown runs before each regular round and
  each Sudden Death round.
- If either player becomes Not Ready during the countdown, cancel the
  countdown and reset both players to Not Ready.
- Once the countdown completes, the round begins.
3.3 Word selection
- The server randomly selects a word from a predefined word pool for
  the selected difficulty.
- Both players receive the same word.
- The word remains visible throughout the round.
- Players cannot skip, reroll or change the word.
- A new, non-repeating word is selected for each new round within the same match (if an extended Sudden Death exhausts the difficulty pool, avoid repeating the immediately preceding word).
4. Round flow
1. The server starts the synchronized countdown.
2. The server starts the round timer and sends the same word to both
   players.
3. Each player draws independently on their own canvas.
4. Neither player can see the opponent's drawing during the round.
5. A player may submit early. Submission locks that player's canvas.
6. If both players submit early, the round moves to reveal/judging
   immediately.
7. If the timer expires, the server enforces a 5-second post-expiry
   finalization window so clients can lock the canvas and flush or
   submit their latest local drawing before any remaining unsubmitted
   stream is automatically finalized.
8. Once both drawings are secured, reveal both drawings simultaneously
   (via `round:reveal`) before AI evaluation begins.
9. The AI evaluator scores the drawings.
10. Show the round scores and updated cumulative leaderboard for 5 seconds
    before advancing to the next round's countdown (or Sudden Death /
    match completion).
The canvas becomes read-only after submission or timer expiry.
5. Drawing canvas and tools
5.1 Canvas baseline
- Both players use the same logical canvas dimensions and evaluation
  conditions.
- The canvas is white by default and uses a responsive 4:3 aspect
  ratio.
- A proposed internal drawing resolution is 1200 × 900 pixels;
  validate this during implementation.
- Players may zoom and pan.
- An optional light grid can be toggled. It must not appear in
  exported drawings or be included in AI evaluation.
- Canvas background/theme options may be offered as a player
  preference, but must not alter the underlying drawing dimensions or
  evaluation conditions.
5.2 Tools
V1 drawing tools: - Brush - Eraser - Colour picker - Brush-size
control - Undo and redo - Line - Rectangle - Circle - Clear canvas

Brush variants: - Solid - Soft/airbrush - Dashed

Brush size, colour and opacity are adjustable. Opacity ranges from
0--100% and applies to brush and shape tools; default opacity is 100%.

Rectangle and circle tools support outline, fill or both. Shape
thickness is independently adjustable.
5.3 Editing behaviour
- Clear canvas requires confirmation.
- Undo can restore a cleared canvas.
- Undo/redo history covers strokes, erasing, shapes and clear-canvas
  actions.
- History has a sensible memory limit.
- Keyboard shortcuts:
  - Ctrl+Z: Undo
  - Ctrl+Y: Redo
  - E: Eraser
  - B: Brush
  - [ and ]: Decrease/increase brush size
- Shortcuts must not hijack normal browser behaviour while a text
  input is focused.
- No image upload, clipboard image paste, internal copy/paste or
  selection tool in V1.
5.4 Device input
- Desktop/laptop: mouse.
- Mobile and tablet: touch.
- No dedicated stylus optimization or pressure sensitivity requirement
  in V1.
- On touch devices, one finger draws; two fingers zoom/pan.
- Support desktop, mobile and tablet layouts. Mobile has a dedicated
  optimized layout; tablet uses an adaptive layout.
- Support portrait and landscape orientations. Rotation during a round
  must not interrupt gameplay or lose drawing state.
6. Autosave and drawing synchronization
- Drawing state is synchronized with the server during a round.
- Autosave/synchronization is attempted every 10 seconds.
- Failed synchronization attempts are retried automatically while
  retaining the local drawing.
- At timer expiry, the client makes the canvas read-only and flushes
  pending updates for up to 5 seconds.
- If synchronization still fails, the client submits the latest local
  drawing directly.
- The server validates drawing payload format, size and content before
  accepting it.
- A drawing must be secured before it is evaluated.
- The system must avoid evaluating or awarding scores more than once
  for the same round/player submission.
7. AI evaluation and scoring
7.1 Scoring rubric
Each drawing is scored out of 100 using: - Recognizability: 40 points -
Key visual features: 30 points - Relevance to the word: 15 points -
Completeness: 15 points

Only the final score is shown to players; do not show the category
breakdown in live matches.
7.2 Evaluation rules
- Both drawings are revealed simultaneously before AI evaluation
  begins.
- The UI may display the judging status message: "The Art Master is
  judging".
- A blank drawing receives 0 and does not require an AI API call.
- An unrelated drawing is evaluated and may receive 0.
- AI evaluation is retried up to three attempts total.
- If all attempts fail, preserve both drawings and match state. Do not
  declare a winner until evaluation succeeds.
- Players may retry the evaluation later when the service is
  available.
- Retrying must not create duplicate score awards.
- The same evaluation rules must be applied to both players.
8. Scores, results and winning
- Scores are cumulative across regular rounds.
- After each round, show both round scores and the updated cumulative
  scores.
- After the final regular round, the player with the higher cumulative
  score wins.
- If cumulative scores are tied, enter Sudden Death.
- Sudden Death uses the same word-selection, timer, submission, reveal
  and evaluation rules.
- Sudden Death repeats until one player scores higher in a Sudden
  Death round.
- The results screen shows both drawings, both players' scores,
  cumulative totals and the winner.
- Both players can download either drawing as a PNG.
- Players can send emoji reactions to revealed drawings. Reactions are
  visible to both players in real time on the results screen.
- No global leaderboard, persistent player ranking or match history in
  V1.
9. Rematch and returning to the lobby
- After results, show both Play Again and Return to Lobby.
- A rematch requires both players to accept.
- The other player has 30 seconds to accept a rematch request.
- If the other player declines or does not respond in time, both
  players return to the lobby.
- A rematch reuses the same settings, selects fresh words and resets
  scores.
- If one player returns to the lobby while the other remains on the
  results screen, the inactive player has 5 minutes to return. After
  that, both are automatically returned to the lobby.
- No match history is retained after the room expires.
10. Disconnects, reconnects and browser refresh
- A disconnected player has a 30-second reconnection grace period.
- The round timer continues while a player is disconnected.
- Reconnecting within the grace period restores the canvas, timer,
  round and submission state.
- If a player does not reconnect within the grace period, they
  forfeit; the match transitions to `MATCH_COMPLETED` with the remaining
  player declared the winner (`INTERRUPTED` is reserved for unrecoverable
  system failures without a valid winner).
- No replacement player may join after a match has started.
- A browser refresh during a match should automatically reconnect the
  player to the ongoing match and restore their state, without a
  confirmation prompt.
- Refresh/reconnect must not reset the timer or erase a submitted
  drawing.
- One active game session per guest identity per device. Duplicate
  tabs should reconnect to the existing session or show a clear
  warning rather than creating conflicting sessions.
11. Lobby chat, in-round messages and reporting
11.1 Lobby chat
- Lobby chat is text-only.
- Maximum message length: 200 characters.
- A player may send one message every 3 seconds.
- Messages cannot be edited or deleted.
- Chat persists for the room session.
- Players can report an individual message with a required reason:
  harassment, inappropriate content, spam or other.
- Reports are private and do not automatically punish, block or delete
  the reported content.
- A report includes the reported message and up to three messages
  before and after it.
- Reports are retained for 30 days.
- A player cannot submit duplicate reports against the same message.
- Reporting remains available throughout the room session, including
  after a match.
11.2 In-round preset messages
- During an active round, players may send quick preset messages only.
- Examples include "Good luck!", "What is that? 😂", "I'm winning!"
  and "Wait till you see mine!"
- No unrestricted text chat during active rounds.
11.3 Reactions
- Emoji reactions are available on the results/reveal experience.
- Reactions are visible to both players in real time.
12. Audio, appearance and preferences
- Include sound effects for important moments such as countdown, round
  start/end, submission, judging, score reveal and winner celebration.
- Include one default arcade-style background music track in V1.
- Music and sound effects have separate mute/volume controls.
- The UI follows the device's system dark/light theme by default.
- Players may manually override the theme in Settings; remember their
  choice on the same device. Provide a way to return to system-default
  behaviour.
- Maintain one consistent visual identity; no player-selectable
  accent-colour palettes or complete alternate visual themes in V1.
- Canvas background/theme options and drawing workspace preferences
  are separate from overall UI theme customization.
- Provide a dedicated Settings menu for general preferences and quick
  controls where useful during gameplay.
13. Help and accessibility
- Do not automatically launch a tutorial or onboarding walkthrough.
- Provide a How to Play option/button that opens instructions on
  demand.
- Instructions explain the objective, rounds, timer, drawing tools,
  submission, AI judging and scoring.
- Accessibility baseline:
  - Readable text and sufficient contrast
  - Colourblind-friendly palettes
  - Adjustable text size
  - Visible keyboard focus indicators
  - Keyboard-accessible controls
  - Reduced-motion support
14. Room and service failure handling
- Preserve game state when temporary service failures occur.
- If the AI service is unavailable or its quota is exhausted, disable
  the affected judging action temporarily, explain the issue, preserve
  drawings and match state, and allow retry when available.
- Do not use a fallback scoring method that could judge the players
  inconsistently.
- Show clear, user-understandable error states; do not silently
  discard progress.
- Essential game state, timer and scoring decisions are
  server-authoritative.
15. Explicitly out of scope for V1
- Public rooms or public matchmaking
- More than two active players
- Spectator mode
- Player accounts and sign-in
- Global leaderboards and persistent player rankings
- Match history and gallery
- Additional game modes (Free Draw, Guess the Drawing, etc.)
- Image upload, clipboard image paste, copy/paste or selection tools
- Unrestricted in-round text chat
- Stylus-specific optimization or pressure sensitivity
- Persistent cosmetics, unlockables, badges and titles
- Public player profiles
16. Decisions requiring implementation validation
The following are intentionally not treated as hard technical
guarantees: - 1200 × 900 internal canvas resolution is a proposed
baseline to validate. - A 2-minute cooldown after a rejected join
request is proposed and should be confirmed before implementation. -
Browser storage availability, free-tier limits and third-party service
availability can affect persistence and uptime. - The exact UI for
canvas themes and workspace customization should be specified in design
work without changing fairness or drawing dimensions.