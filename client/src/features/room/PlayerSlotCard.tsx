import type { PlayerState } from '@draw-battle/shared';
import { useState } from 'react';
import { MascotAvatar, StickerBadge, StudioButton } from '../../components/ui';
import { AVATAR_DISPLAY } from '../guest/avatarDisplay';
import { ShuffleIcon, UserPlusIcon } from './lobbyIcons';

export interface PlayerSlotCardProps {
  slotNumber: 1 | 2;
  player: PlayerState | null;
  currentGuestId: string;
  isCurrentGuestHost: boolean;
  isBusy: boolean;
  hasPendingTransfer: boolean;
  onEditProfile?: () => void;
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
  onEditProfile,
  onKick,
  onRequestHostTransfer,
}: PlayerSlotCardProps) {
  const [confirmingKick, setConfirmingKick] = useState(false);

  if (!player) {
    return (
      <div
        className="studio-player-card studio-player-card--empty"
        data-testid={`player-slot-${slotNumber}`}
      >
        <StickerBadge tone="neutral">Player {slotNumber}</StickerBadge>
        <div className="studio-player-card__empty-icon" aria-hidden="true">
          <UserPlusIcon size={28} />
        </div>
        <p className="studio-player-card__empty-title">Waiting for a friend…</p>
        <p className="studio-hint">Share the room code or invite link above.</p>
      </div>
    );
  }

  const isSelf = player.guestId === currentGuestId;
  const avatar = AVATAR_DISPLAY[player.avatar];
  const ring = slotNumber === 1 ? 'primary' : 'secondary';

  return (
    <div
      className="studio-player-card"
      data-testid={`player-slot-${slotNumber}`}
    >
      <div className="studio-player-card__top">
        <StickerBadge tone={player.isHost ? 'primary' : 'neutral'}>
          {player.isHost ? 'Host' : `Player ${slotNumber}`}
        </StickerBadge>
        <StickerBadge tone={player.isReady ? 'tertiary' : 'neutral'}>
          {player.isReady ? '✓ Ready' : 'Not Ready'}
        </StickerBadge>
      </div>

      <MascotAvatar avatar={player.avatar} size="xl" ring={ring} />

      <div>
        <h2 className="studio-player-card__name">
          {player.username}
          {isSelf ? (
            <span
              className="studio-hint"
              style={{
                display: 'inline-block',
                marginLeft: '8px',
                fontFamily: 'var(--font-body)',
              }}
            >
              (You)
            </span>
          ) : null}
        </h2>
        <p
          className={`studio-player-card__mascot ${slotNumber === 2 ? 'studio-player-card__mascot--p2' : ''}`}
        >
          {avatar.mascotName}
        </p>
      </div>

      <div className="studio-player-card__footer">
        <span>
          {player.connectionStatus === 'connected'
            ? '● Connected'
            : '○ Disconnected'}
        </span>

        {isSelf && onEditProfile ? (
          <button
            type="button"
            className="studio-link-btn studio-player-card__swap-btn"
            aria-label="Swap mascot"
            title="Swap mascot"
            disabled={isBusy}
            onClick={onEditProfile}
          >
            <ShuffleIcon size={13} />
            <span>Swap</span>
          </button>
        ) : null}
      </div>

      {isCurrentGuestHost && !isSelf ? (
        <div className="studio-player-card__actions">
          {confirmingKick ? (
            <div
              className="confirm-inline"
              role="group"
              aria-label="Confirm kick"
            >
              <span className="confirm-text">Kick {player.username}?</span>
              <StudioButton
                variant="danger"
                size="sm"
                disabled={isBusy}
                onClick={() => {
                  setConfirmingKick(false);
                  void onKick(player.guestId);
                }}
              >
                Confirm Kick
              </StudioButton>
              <StudioButton
                variant="neutral"
                size="sm"
                disabled={isBusy}
                onClick={() => setConfirmingKick(false)}
              >
                Cancel
              </StudioButton>
            </div>
          ) : (
            <>
              <StudioButton
                variant="neutral"
                size="sm"
                disabled={isBusy || hasPendingTransfer}
                onClick={() => void onRequestHostTransfer(player.guestId)}
              >
                {hasPendingTransfer ? 'Transfer Pending…' : 'Transfer Host'}
              </StudioButton>
              <StudioButton
                variant="danger"
                size="sm"
                disabled={isBusy}
                onClick={() => setConfirmingKick(true)}
              >
                Kick
              </StudioButton>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
