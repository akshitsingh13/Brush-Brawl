Draw Battle --- Product Requirements Document
Document: PRD.md
Version: 1.0
Status: Finalized V1 baseline
Product: Draw Battle
Related document: GAME_RULES.md
1. Product summary
Draw Battle is a browser-based, casual social drawing game for two
friends. Players create or join a private room, receive the same word,
draw independently against a timer and reveal their drawings together.
An AI evaluator judges both drawings, and the player with the higher
cumulative score wins.

The product is designed for spontaneous play: friends who have a few
free minutes can quickly open the website, invite one another and play a
few rounds without creating accounts or installing an application.

Draw Battle combines: 1. Timed drawing battles. 2. AI-based drawing
evaluation. 3. Light-hearted social play with friends.

The product should feel playful and goofy with an energetic arcade-style
presentation.
2. Product vision
Make it effortless for friends to turn a spare moment into a fun drawing
battle.

The game is not intended to be a serious art competition or a
professional drawing tool. Its value comes from the combination of a
simple challenge, friendly competition, AI judgement and the reactions
that happen when drawings are revealed.
3. Problem and opportunity
Friends looking for a quick multiplayer activity may not want to install
a game, create accounts, learn complicated rules or commit to a long
session.

Draw Battle addresses this by offering: - Browser access with no
installation. - Guest access with a username and preset avatar. -
Private rooms through a short code or invitation link. - A simple,
repeatable round structure. - A surprising shared reveal and AI score. -
A low-friction way to rematch or return to the lobby.
4. Target audience
The product is for: - School and college friend groups. - Friends and
families. - Online friend groups who already spend time together. -
Casual players looking for a quick multiplayer activity.

The common need is accessible, low-commitment entertainment. V1 does not
target professional artists or competitive esports players.
5. Product principles
1. Fast to start: Minimize steps between visiting the site and
   playing.
2. Social first: The experience should be enjoyable with a friend,
   not dependent on solo progression.
3. Casual, not demanding: Players should decide how long to play;
   there is no forced session duration.
4. Fair and understandable: Both players receive the same word and
   equivalent drawing/evaluation conditions.
5. Resilient by design: Temporary disconnects and AI failures must
   not silently destroy game progress.
6. Honest AI: Clearly communicate when AI evaluation is unavailable
   or simulated in demo mode.
7. Guest-first privacy: Collect and retain only what is needed for
   the active experience.
8. Portfolio-quality engineering: Build and present the product
   with professional testing, deployment and documentation practices.
6. Core user journeys
6.1 First-time visitor
1. Visitor opens the website.
2. Sees an engaging landing page explaining the game and a prominent
   Play Now action.
3. May choose Try Demo.
4. Selects Play Now to reach Create Room / Join Room.
5. Creates or joins a private room without signing in.
6.2 Host creates a room
1. Player chooses Create Room.
2. Enters a username and selects a preset avatar if not already
   remembered on the device.
3. Creates a private room.
4. Configures difficulty, round count and timer.
5. Shares a room code or invitation link.
6. Approves the other player's join request.
7. Both players become Ready and start the match.
6.3 Invited player joins
1. Player opens the invitation link or enters the room code.
2. The invitation link takes them directly to the room-joining
   experience.
3. Player enters or confirms their guest username and avatar.
4. Host approves the request.
5. Player enters the lobby and becomes Ready.
6.4 Play a match
1. Both players are Ready.
2. A synchronized countdown begins.
3. Both players receive the same word and draw independently.
4. Drawings remain hidden from the opponent until both are submitted or
   time expires.
5. Drawings are revealed simultaneously.
6. The AI evaluator judges the drawings.
7. Players see scores and cumulative standings.
8. The match continues through the configured rounds and, if needed,
   Sudden Death.
6.5 Match completion
1. Results show both drawings, scores, totals and the winner.
2. Players may react to the drawings.
3. Players may download a drawing and share it with a preset invitation
   message and website link.
4. Players choose Play Again or Return to Lobby.
6.6 Invalid or expired invitation
Show a friendly explanation that the room is unavailable, with actions
to enter another room code or create a new room, plus a way back to the
homepage.
6.7 Returning guest
Remember username, avatar and selected UI theme on the same device where
browser storage is available. Do not create an account or imply
cross-device identity.
7. Functional requirements
The authoritative, detailed gameplay rules are in GAME_RULES.md. This
section summarizes product-level capabilities.
7.1 Landing page and entry
- Provide a polished landing page with an engaging hero, concise game
  explanation, gameplay preview/screenshots, short How to Play
  information and a prominent Play Now action.
- Provide Try Demo on the landing page and from the play entry screen.
- Play Now leads to Create Room / Join Room.
- Invitation links lead directly to the room-joining experience.
- Invalid or expired invitations provide recovery actions rather than
  a dead end.
- The website is browser-based; no installation is required.
7.2 Private rooms and guest access
- V1 supports private rooms only.
- Players can join through a room code or invitation link.
- No registration or login.
- Guest username and preset avatar.
- Host approval for join requests.
- Room configuration and host controls as defined in GAME_RULES.md.
- Public rooms and stranger matchmaking are future scope.
7.3 Core gameplay
- One game mode in V1: Classic 1v1 Draw Battle.
- Same word for both players; independent simultaneous drawing.
- Configurable difficulty, rounds and timer.
- Server-authoritative countdown, timer, submissions, match state and
  scores.
- Simultaneous reveal and AI judging.
- Cumulative scores and Sudden Death for ties.
- Rematch and return-to-lobby options.
- No spectator mode.
7.4 Drawing experience
- Shared drawing engine for demo and live play.
- Brush, eraser, colour picker, size, opacity, undo/redo, line,
  rectangle, circle and clear-canvas tools.
- Brush variants and shape fill/outline options as defined in
  GAME_RULES.md.
- Responsive 4:3 canvas with zoom/pan.
- Dedicated mobile layout and adaptive tablet layout.
- Mouse on desktop; touch on mobile/tablet.
- Both portrait and landscape orientations supported.
- Canvas/workspace personalization may be offered without changing
  fair drawing conditions.
- No image upload or clipboard image paste in V1.
7.5 AI evaluation
- Evaluate drawings using the documented 100-point rubric in
  GAME_RULES.md.
- Do not call the AI for blank drawings.
- Retry failed evaluations up to three attempts total.
- If evaluation remains unavailable, preserve the drawings and match
  state and allow later retry.
- Do not declare a winner until both drawings have been evaluated.
- Prevent duplicate score awards.
- The live match shows the final score only, not the rubric breakdown.
7.6 Social interaction
- Lobby text chat with limits and reporting as defined in
  GAME_RULES.md.
- Quick preset messages during active rounds; no unrestricted in-round
  text chat.
- Live emoji reactions on the results/reveal experience.
- Download either player's drawing as PNG.
- Provide share actions where supported, with a preset message
  containing the website link.
- Let the player choose a branded image with game identity/website URL
  or a clean image without branding.
- No global leaderboard, public profiles or persistent match history
  in V1.
7.7 Audio, appearance and preferences
- One default arcade-style background music track.
- Sound effects for important gameplay moments.
- Separate music and sound-effect mute/volume controls.
- Follow device dark/light theme by default, with manual override and
  same-device preference persistence.
- One consistent visual identity; no user-selectable accent palette or
  complete alternate UI themes.
- Settings menu for general preferences, with quick controls where
  useful during gameplay.
7.8 Help and accessibility
- No automatic tutorial or onboarding walkthrough.
- Provide an on-demand How to Play option.
- Include readable text, adequate contrast, colourblind-friendly
  palettes, adjustable text size, visible focus indicators,
  keyboard-accessible controls and reduced-motion support.
- English only in V1.
7.9 Demo mode
Demo mode is a portfolio and discovery experience, not a live
multiplayer mode.

Confirmed demo direction: - Visitors can access Try Demo from the
landing page and play entry screen. - Demo is a one-round playable
experience. - Use the actual drawing engine. - Simulate the opponent and
AI evaluation; do not make real AI judging API calls for demo results. -
Visitors choose Easy, Medium or Hard; select a random word from the
corresponding word pool. - Use the live game's configured timer
behaviour. - Demo is completely separate from live multiplayer: no real
room creation, Socket.IO match session, live player statistics or real
score records. - Clearly disclose before starting that the opponent and
AI evaluation are simulated, and keep a visible Demo Mode indicator
during play. - Demo results are temporary and cannot be downloaded or
shared. - Provide Play Demo Again on the results screen; each replay
starts fresh. - Do not save demo progress.

Some low-level demo presentation details are intentionally left to
design/implementation rather than expanding the PRD further.
8. Non-functional requirements
8.1 Reliability and recovery
- Production-grade reliability is a product objective.
- Preserve match state through temporary disconnects and service
  failures.
- Restore a reconnecting player's drawing, timer and match state.
- Prevent duplicate submissions and duplicate score awards.
- Handle AI API failures and quota exhaustion gracefully.
- Never silently discard drawings or match progress.
- Server-authoritative logic governs essential game state and scoring.
8.2 Performance and responsiveness
- Fast room creation and joining.
- Responsive drawing with minimal input lag.
- Minimal delay for real-time game synchronization.
- Quick transitions between rounds.
- AI result timing depends on the external AI service; communicate
  judging status and handle delays/failures gracefully.
- No numeric latency or throughput targets have been approved yet.
  Establish measurable targets after a working baseline and realistic
  tests exist.
8.3 Compatibility
- Support modern stable Chrome, Edge, Firefox and Safari on desktop
  and mobile.
- Support desktop, mobile and tablets.
- Mobile supports portrait and landscape; tablet uses an adaptive
  layout.
- Browser-based access; no installation required.
8.4 Accessibility
- Meet the V1 baseline in §7.8.
- Advanced screen-reader optimization and extensive accessibility
  certification/testing are not currently committed for V1.
8.5 Privacy and data handling
- No user accounts or persistent player profiles in V1.
- Store only data required for an active room/match.
- Delete temporary room and match data when the room expires.
- Retain operational logs for debugging and reliability monitoring
  while avoiding unnecessary personal information.
- Avoid placing drawings, chat content or other unnecessary gameplay
  data in operational logs.
- Use privacy-conscious product analytics based on anonymous events,
  such as room creation, match completion, rematch acceptance,
  disconnects/reconnections and AI evaluation success/failure.
- No persistent match history.
8.6 Testing and quality
- Comprehensive engineering testing: unit, integration, end-to-end,
  multiplayer flow, load, security and cross-browser/device testing.
- External user testing: invite people unfamiliar with development,
  observe whether they can discover, join and complete a match without
  guidance, collect feedback and iterate.
- Do not claim a test has passed unless it has actually been run.
9. Product goals and success criteria
V1 has three product goals, in this priority order:
1. Deliver a polished core experience: A complete, smooth and
   reliable game that is publicly accessible.
2. Validate the experience: Determine whether external users can
   understand and enjoy the game.
3. Enable organic discovery: Make sharing and inviting friends
   easy.
V1 is successful when: - Core gameplay works reliably without
release-blocking defects. - External users can independently create/join
rooms and complete matches without developer assistance. - Players enjoy
the experience and voluntarily invite friends to play again. - The
product can be demonstrated end-to-end to a recruiter or reviewer.

Basic privacy-conscious analytics will help measure usage and identify
friction. No numeric business or retention targets have been approved
yet; set targets after initial user testing and baseline data.
10. V1 scope and priorities
P0 --- Core release requirements
- Public browser-based application and landing page.
- Private 1v1 rooms with room codes and invitation links.
- Guest access without registration.
- Core drawing engine and tools.
- Synchronized rounds, timer, submissions and simultaneous reveal.
- AI evaluation, scoring, cumulative results and Sudden Death.
- Reconnection and state recovery.
- Essential settings, How to Play information and responsive device
  support.
- Reliable handling of AI/service failures.
- A complete match flow from room creation through results and
  rematch/lobby.
P1 --- Important V1 experience
- Preset avatars and same-device guest preference persistence.
- Lobby chat and in-round preset messages.
- Emoji reactions.
- Drawing download and sharing.
- Background music and sound effects with separate controls.
- Canvas/workspace preferences.
- Privacy-conscious analytics.
- Guided, playable demo mode.
- Accessibility baseline.
- Portfolio presentation and supporting documentation.
P2 --- Can be postponed if time or budget is constrained
- Non-essential cosmetic polish and secondary customization details.
- Enhancements that do not affect the core match journey.
- Additional music tracks and cosmetic collections.
The priority labels guide delivery trade-offs; they do not silently
remove confirmed requirements. If a P1/P2 item is deferred, document it
explicitly in the release notes or backlog.
11. Explicitly out of scope for V1
- Public rooms and public matchmaking.
- More than two players and spectator mode.
- User accounts, sign-in and persistent player profiles.
- Global leaderboard and long-term player rankings.
- Match history and gallery.
- Additional game modes.
- Persistent cosmetics, unlockable avatars, badges and titles.
- In-round unrestricted text chat.
- Stylus-specific optimization.
- Native desktop/mobile applications and PWA installation.
- Additional UI colour schemes or complete alternate visual themes.
- Ads or a committed monetization model.
12. Launch and portfolio requirements
V1 should be a portfolio-grade public release, not just a local
prototype.

Launch package: - Publicly accessible deployed application. -
Professional landing page. - Well-documented GitHub repository and
README. - Architecture and technical documentation. - Demo video showing
the core experience. - Setup instructions and documented limitations. -
Guided playable demo for visitors/recruiters. - Clear explanation of
which demo features are simulated.

The project should demonstrate: - Full-stack engineering: frontend,
backend, APIs and database. - Real-time systems: multiplayer
synchronization, concurrency and server-authoritative state. - AI
integration: vision-based evaluation, structured outputs, retries and
failure handling. - Production engineering: testing, deployment,
security, logging, monitoring and performance.

The user's personal goal is to use this project as strong internship
portfolio evidence. That goal should influence engineering quality and
presentation, but the PRD remains focused on product requirements.
13. Deployment and operating constraints
- Prefer production-style deployment with independently deployable
  frontend/backend services, a managed database, environment-based
  configuration, CI/CD and staging/production environments.
- Exact providers and architecture are to be decided in a separate
  technical architecture document.
- Current available budget is approximately ₹100--₹200 maximum.
  Treat this as a strict planning constraint, not a promise that all
  required services can operate within that amount.
- Prefer free tiers and avoid paid subscriptions wherever possible.
- Check free-tier quotas, retention limits, payment requirements and
  current terms before selecting a provider.
- Minimize AI API calls and avoid real AI API usage in demo mode.
- If a free-tier service reaches its quota, disable the affected
  functionality temporarily, explain the issue, preserve game state
  and allow retry when service is available.
- Keep the architecture portable so providers can be changed if limits
  or pricing change.
14. Business model and monetization
- V1 monetization is undecided.
- Advertising may be considered after launch, once the product has a
  domain and real traffic.
- Ads are not a V1 requirement.
- Any future advertising decision should be based on traffic and user
  feedback and must not interrupt active gameplay.
15. Post-V1 direction
After V1: - Improve existing features using user feedback, testing and
analytics. - Consider public rooms, global leaderboards, additional game
modes, player accounts and other requested capabilities. - Prioritize
future work using a balanced assessment of user feedback, product impact
and engineering value. - Treat all post-V1 features as roadmap
candidates, not V1 commitments.
16. Known open decisions and assumptions
These items are deliberately not invented or finalized in this PRD:
1. Exact hosting providers and service limits: Decide during
   architecture planning after checking current free-tier terms.
2. Exact performance thresholds: Establish measurable targets after
   baseline testing.
3. Exact analytics implementation and retention: Define event
   schema, privacy controls and retention before implementation.
4. Canvas theme/workspace customization details: Specify in UX
   design; preserve fair drawing conditions.
5. Share destination and URL: Add the final production domain when
   available; native share support varies by browser/device.
6. Rejected join-request cooldown: A 2-minute cooldown is proposed
   in GAME_RULES.md and needs implementation confirmation.
7. Canvas internal resolution: 1200 × 900 is a proposed baseline in
   GAME_RULES.md, subject to validation.
8. Operational log retention: Set a documented retention period
   that supports debugging while minimizing data.
9. Demo timer configuration: Reuse the live timer behaviour; exact
   demo setup defaults should be finalized in implementation/design.
17. Relationship to other documentation
- GAME_RULES.md: authoritative detailed gameplay and room behaviour.
- PRD.md: product vision, users, product requirements, scope,
  success criteria and launch constraints.
- ARCHITECTURE.md (to be created): system architecture, data model,
  APIs, real-time events, AI integration, deployment topology and
  technology decisions.
- Design specifications: screen layouts, interaction states,
  responsive behaviour and visual system.
- Engineering backlog: implementation tasks, acceptance criteria and
  delivery sequencing.