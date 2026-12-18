import type { GameCountdownPayload, PlayerState } from '@draw-battle/shared';
import { formatRemainingSeconds } from '../../room/roomHelpers';

export interface NextRoundCountdownProps {
  readonly countdown: GameCountdownPayload;
  readonly totalRegularRounds: number;
  readonly nowMs: number;
  readonly players?: ReadonlyArray<PlayerState>;
}

/**
 * Dedicated between-round countdown view (visually distinct from initial lobby
 * setup) driven exclusively by the server-authoritative countdown deadline.
 */
export function NextRoundCountdown({
  countdown,
  totalRegularRounds,
  nowMs,
  players = [],
}: NextRoundCountdownProps) {
  const remainingSeconds = formatRemainingSeconds(countdown.endsAt, nowMs);
  const nextRoundNumber = countdown.nextRoundNumber ?? 2;
  const resolvedTotalRegular =
    countdown.totalRegularRounds ?? totalRegularRounds;
  const isSuddenDeath =
    countdown.isSuddenDeath ?? nextRoundNumber > resolvedTotalRegular;

  return (
    <section
      className="flex flex-col items-center gap-4 rounded-3xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-6 text-center shadow-sm"
      role="status"
      aria-live="polite"
      data-testid="next-round-countdown"
    >
      <span className="shell-badge">
        {isSuddenDeath ? 'Sudden Death Tiebreaker' : 'Next Round Starting'}
      </span>

      <h2
        className="text-2xl font-extrabold text-[var(--db-ink,#242238)]"
        data-testid="next-round-countdown-title"
      >
        {isSuddenDeath
          ? `Sudden Death · Round ${nextRoundNumber}`
          : `Round ${nextRoundNumber} of ${resolvedTotalRegular}`}
      </h2>

      <p className="text-sm text-[var(--db-ink-muted,#5A5672)]">
        {isSuddenDeath
          ? 'Scores are tied! Get ready to draw the tiebreaker word.'
          : 'Get ready — your next drawing prompt is about to begin.'}
      </p>

      <div
        className="flex h-20 w-20 items-center justify-center rounded-full border-4 border-[var(--db-accent,#4F46E5)] bg-[var(--db-accent-soft,#EEF2FF)] text-3xl font-black text-[var(--db-accent,#4F46E5)]"
        data-testid="next-round-countdown-seconds"
      >
        {remainingSeconds}s
      </div>

      {players.length > 0 ? (
        <div
          className="flex flex-wrap justify-center gap-3 pt-1"
          aria-label="Current players"
        >
          {players.map((player) => (
            <span
              key={player.guestId}
              className="rounded-xl border border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface,#FFFFFF)] px-3 py-1.5 text-xs font-bold text-[var(--db-ink,#242238)]"
            >
              {player.username}
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}
