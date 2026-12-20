import type { GameCountdownPayload, PlayerState } from '@draw-battle/shared';
import { MascotAvatar } from '../../../components/ui';
import { formatRemainingSeconds } from '../../room/roomHelpers';
import {
  ART_MASTER_IMAGE_ALT,
  ART_MASTER_IMAGE_SRC,
} from '../roundRevealAssets';

const COUNTDOWN_RING_RADIUS = 58;
const COUNTDOWN_RING_CIRCUMFERENCE = 2 * Math.PI * COUNTDOWN_RING_RADIUS;
const MAX_COUNTDOWN_SECONDS = 5;

export interface NextRoundCountdownProps {
  readonly countdown: GameCountdownPayload;
  readonly totalRegularRounds: number;
  readonly nowMs: number;
  readonly players?: ReadonlyArray<PlayerState>;
  readonly currentGuestId?: string;
}

/**
 * Concept B — Next Round Intermission screen driven exclusively by the
 * server-authoritative countdown deadline. Animations synchronize with
 * `remainingSeconds` without introducing any independent gameplay timer.
 */
export function NextRoundCountdown({
  countdown,
  totalRegularRounds,
  nowMs,
  players = [],
  currentGuestId,
}: NextRoundCountdownProps) {
  const remainingSeconds = formatRemainingSeconds(countdown.endsAt, nowMs);
  const nextRoundNumber = countdown.nextRoundNumber ?? 2;
  const resolvedTotalRegular =
    countdown.totalRegularRounds ?? totalRegularRounds;
  const isSuddenDeath =
    countdown.isSuddenDeath ?? nextRoundNumber > resolvedTotalRegular;
  const isFinalBeat = remainingSeconds <= 0;

  const progressFraction = Math.min(
    1,
    Math.max(0, remainingSeconds / MAX_COUNTDOWN_SECONDS),
  );
  const ringDashOffset = COUNTDOWN_RING_CIRCUMFERENCE * (1 - progressFraction);

  const orderedPlayers = [...players].sort((a, b) => {
    if (currentGuestId && a.guestId === currentGuestId) return -1;
    if (currentGuestId && b.guestId === currentGuestId) return 1;
    return 0;
  });

  const roundLabel = isSuddenDeath
    ? `Sudden Death · Round ${nextRoundNumber}`
    : `Round ${nextRoundNumber} of ${resolvedTotalRegular}`;

  return (
    <section
      className="studio-intermission-card"
      role="status"
      aria-live="polite"
      data-testid="next-round-countdown"
    >
      <div className="studio-intermission-grid">
        {/* Left: The Art Master & Fresh Blank Sheet Scene */}
        <div className="studio-intermission-scene">
          <div className="studio-intermission-bubble">
            <span>
              {isSuddenDeath
                ? 'Scores are tied! One more sheet…'
                : 'Fresh paper! Clear your mind…'}
            </span>
          </div>

          <div className="studio-intermission-stage">
            <div className="studio-intermission-master">
              <div className="studio-intermission-master__frame">
                <img
                  src={ART_MASTER_IMAGE_SRC}
                  alt={ART_MASTER_IMAGE_ALT}
                  className="studio-intermission-master__img"
                />
              </div>
              <span className="studio-intermission-master__tag">
                The Art Master
              </span>
            </div>

            <div className="studio-intermission-sheet" aria-hidden="true">
              <div className="studio-intermission-sheet__holes">
                <span />
                <span />
                <span />
                <span />
                <span />
              </div>

              <div className="studio-intermission-sheet__canvas sketch-grid">
                <svg viewBox="0 0 180 110" className="studio-intermission-svg">
                  <path
                    d="M26 70 Q52 46 78 68 T130 62"
                    fill="none"
                    stroke="var(--studio-primary)"
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    className="studio-anim-stroke"
                  />
                  <path
                    d="M136 32 L140 42 L150 42 L142 48 L145 58 L136 52 L127 58 L130 48 L122 42 L132 42 Z"
                    fill="var(--studio-tertiary)"
                    stroke="var(--studio-outline)"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                  />
                  <g className="studio-anim-pencil">
                    <rect
                      x="34"
                      y="42"
                      width="10"
                      height="24"
                      rx="2"
                      fill="var(--studio-tertiary)"
                      stroke="var(--studio-outline)"
                      strokeWidth="2"
                    />
                    <polygon
                      points="34,66 44,66 39,74"
                      fill="var(--studio-surface)"
                      stroke="var(--studio-outline)"
                      strokeWidth="2"
                      strokeLinejoin="round"
                    />
                    <circle cx="39" cy="73" r="1.5" fill="var(--studio-ink)" />
                  </g>
                </svg>
                <span className="studio-intermission-sheet__label">
                  Blank Sheet #{nextRoundNumber}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Countdown Focal Point */}
        <div className="studio-intermission-focus">
          <span
            className={`studio-intermission-badge ${
              isSuddenDeath ? 'is-sudden-death' : ''
            }`}
          >
            {isSuddenDeath ? 'Sudden Death Tiebreaker' : 'Next Round Starting'}
          </span>

          <div className="studio-intermission-copy">
            <h2
              className="studio-intermission-title"
              data-testid="next-round-countdown-title"
            >
              {roundLabel}
            </h2>
            <p className="studio-intermission-lead">
              {isSuddenDeath
                ? 'Get ready to draw the tiebreaker word — secret prompt stays hidden until the bell rings.'
                : 'Get your pencils ready! Your next secret prompt stays hidden until the bell rings.'}
            </p>
          </div>

          <div className="studio-intermission-ring-row">
            <div className="studio-intermission-ring-wrap">
              <svg
                viewBox="0 0 140 140"
                className="studio-intermission-ring"
                aria-hidden="true"
              >
                <circle
                  cx="70"
                  cy="70"
                  r={COUNTDOWN_RING_RADIUS}
                  fill="var(--studio-canvas-paper)"
                  stroke="var(--studio-outline-variant)"
                  strokeWidth="6"
                />
                <circle
                  cx="70"
                  cy="70"
                  r={COUNTDOWN_RING_RADIUS}
                  fill="none"
                  stroke={
                    isFinalBeat
                      ? 'var(--studio-secondary)'
                      : 'var(--studio-primary)'
                  }
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={COUNTDOWN_RING_CIRCUMFERENCE}
                  strokeDashoffset={ringDashOffset}
                  className="studio-intermission-ring__progress"
                />
                <circle
                  cx="70"
                  cy="70"
                  r="64"
                  fill="none"
                  stroke="var(--studio-outline)"
                  strokeWidth="2"
                  strokeDasharray="10 6"
                />
              </svg>

              <div className="studio-intermission-ring__value">
                <span
                  key={remainingSeconds}
                  className={`studio-intermission-number ${
                    isFinalBeat ? 'is-draw' : ''
                  }`}
                  data-testid="next-round-countdown-seconds"
                >
                  {isFinalBeat ? 'DRAW!' : `${remainingSeconds}s`}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Compact Player Matchup Strip */}
      {orderedPlayers.length > 0 ? (
        <div
          className="studio-intermission-matchup"
          aria-label="Current players"
        >
          <div className="studio-intermission-players">
            {orderedPlayers.map((player, idx) => (
              <div
                key={player.guestId}
                className="studio-intermission-player-group"
              >
                {idx === 1 ? (
                  <span className="studio-intermission-vs" aria-hidden="true">
                    VS
                  </span>
                ) : null}
                <div className="studio-intermission-player">
                  <MascotAvatar avatar={player.avatar} size="sm" alt="" />
                  <span className="studio-intermission-player__name">
                    {player.username}
                  </span>
                  {currentGuestId && player.guestId === currentGuestId ? (
                    <span className="studio-intermission-player__you">You</span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <span className="studio-intermission-sync">
            <span
              className="studio-intermission-sync__dot"
              aria-hidden="true"
            />
            <span>Next drawing canvas synced</span>
          </span>
        </div>
      ) : null}
    </section>
  );
}
