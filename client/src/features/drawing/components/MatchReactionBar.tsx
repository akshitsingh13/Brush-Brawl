import {
  PRESET_REACTIONS,
  type PlayerState,
  type ReactionEmoji,
  type ReactionReceivedPayload,
} from '@draw-battle/shared';

export interface MatchReactionBarProps {
  readonly players: ReadonlyArray<PlayerState>;
  readonly currentGuestId: string;
  readonly reactions: ReadonlyArray<ReactionReceivedPayload>;
  readonly isConnected: boolean;
  readonly isSending: boolean;
  readonly error: string | null;
  readonly onSendReaction: (emoji: ReactionEmoji) => void | Promise<void>;
}

/**
 * Lightweight real-time reaction bar for reveal and results views.
 */
export function MatchReactionBar({
  players,
  currentGuestId,
  reactions,
  isConnected,
  isSending,
  error,
  onSendReaction,
}: MatchReactionBarProps) {
  const playerNameById = new Map(
    players.map((player) => [player.guestId, player.username]),
  );

  return (
    <section
      aria-label="Match reactions"
      className="flex flex-col gap-2 rounded-2xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] px-4 py-3"
      data-testid="match-reaction-bar"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-[var(--db-ink-muted,#6B7280)]">
          React
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {PRESET_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="rounded-xl border border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] px-2.5 py-1 text-base transition-transform hover:scale-105 disabled:opacity-50"
              disabled={!isConnected || isSending}
              aria-label={`Send ${emoji} reaction`}
              data-testid={`reaction-btn-${emoji}`}
              onClick={() => void onSendReaction(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
      </div>

      {reactions.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          aria-live="polite"
          data-testid="reaction-feed"
        >
          {reactions.slice(-6).map((item, idx) => {
            const senderName =
              item.fromGuestId === currentGuestId
                ? 'You'
                : (playerNameById.get(item.fromGuestId) ?? 'Opponent');
            return (
              <span
                key={item.id ?? `${item.fromGuestId}-${item.sentAt}-${idx}`}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface,#FFFFFF)] px-2.5 py-0.5 text-xs font-semibold text-[var(--db-ink,#242238)]"
              >
                <span>{item.emoji}</span>
                <span>{senderName}</span>
              </span>
            );
          })}
        </div>
      ) : null}

      {error ? (
        <p className="form-alert" role="alert" data-testid="reaction-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
