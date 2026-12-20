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
      className="studio-reaction-bar"
      data-testid="match-reaction-bar"
    >
      <div className="studio-reaction-bar__row">
        <span className="studio-reaction-bar__label">React:</span>
        <div className="studio-reaction-bar__buttons">
          {PRESET_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="studio-reaction-btn"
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
          className="studio-reaction-feed"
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
                className="studio-reaction-pill"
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
