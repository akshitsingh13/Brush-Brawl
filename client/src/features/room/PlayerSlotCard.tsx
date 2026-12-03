import type { PlayerState } from '@draw-battle/shared';
import { useState } from 'react';
import { AVATAR_DISPLAY } from '../guest/avatarDisplay';

export interface PlayerSlotCardProps {
  slotNumber: 1 | 2;
  player: PlayerState | null;
  currentGuestId: string;
  isCurrentGuestHost: boolean;
  isBusy: boolean;
  hasPendingTransfer: boolean;
  onKick: (guestId: string) => Promise<void>;
  onRequestHostTransfer: (guestId: string) => Promise<void>;
}

export function PlayerSlotCard({
  slotNumber,
  player,
  currentGuestId,
  isCurrentGuestHost,
  isBusy,
  hasPendingTransfer,
  onKick,
  onRequestHostTransfer,
}: PlayerSlotCardProps) {
  const [confirmingKick, setConfirmingKick] = useState(false);

  if (!player) {
    return (
      <div
        className="player-slot player-slot--empty"
        data-testid={`player-slot-${slotNumber}`}
      >
        <p className="player-slot-label">Player {slotNumber}</p>
        <p className="player-slot-empty-text">Waiting for a friend to join…</p>
      </div>
    );
  }

  const isSelf = player.guestId === currentGuestId;
  const avatar = AVATAR_DISPLAY[player.avatar];

  return (
    <div className="player-slot" data-testid={`player-slot-${slotNumber}`}>
      <div className="player-slot-header">
        <div className="player-slot-identity">
          <span className="guest-identity-symbol" aria-hidden="true">
            {avatar.symbol}
          </span>
          <div>
            <p className="player-slot-name">
              {player.username}
              {isSelf ? <span className="tag tag-self">You</span> : null}
              {player.isHost ? (
                <span className="tag tag-host">Host</span>
              ) : null}
            </p>
            <p className="player-slot-meta">Avatar: {avatar.label}</p>
          </div>
        </div>

        <div className="player-slot-badges">
          <span
            className={`status-pill ${
              player.connectionStatus === 'connected'
                ? 'status-pill--connected'
                : 'status-pill--disconnected'
            }`}
          >
            {player.connectionStatus === 'connected'
              ? '● Connected'
              : '○ Disconnected'}
          </span>
          <span
            className={`status-pill ${
              player.isReady ? 'status-pill--ready' : 'status-pill--not-ready'
            }`}
          >
            {player.isReady ? '✓ Ready' : 'Not Ready'}
          </span>
        </div>
      </div>

      {isCurrentGuestHost && !isSelf ? (
        <div className="player-slot-actions">
          {confirmingKick ? (
            <div
              className="confirm-inline"
              role="group"
              aria-label="Confirm kick"
            >
              <span className="confirm-text">Kick {player.username}?</span>
              <button
                type="button"
                className="btn btn-destructive btn-sm"
                disabled={isBusy}
                onClick={() => {
                  setConfirmingKick(false);
                  void onKick(player.guestId);
                }}
              >
                Confirm Kick
              </button>
              <button
                type="button"
                className="btn btn-tertiary btn-sm"
                disabled={isBusy}
                onClick={() => setConfirmingKick(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={isBusy || hasPendingTransfer}
                onClick={() => void onRequestHostTransfer(player.guestId)}
              >
                {hasPendingTransfer ? 'Transfer Pending…' : 'Transfer Host'}
              </button>
              <button
                type="button"
                className="btn btn-destructive btn-sm"
                disabled={isBusy}
                onClick={() => setConfirmingKick(true)}
              >
                Kick
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
