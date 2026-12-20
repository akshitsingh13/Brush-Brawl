import type {
  GameCountdownPayload,
  GuestIdentity,
  LobbyChatMessage,
  PendingHostTransfer,
  PendingJoinRequest,
  RoomSettings,
  RoomState,
} from '@draw-battle/shared';
import { useEffect, useState } from 'react';
import { MascotAvatar, StickerBadge, StudioButton } from '../../components/ui';
import {
  acceptHostTransfer,
  approveJoinRequest,
  declineHostTransfer,
  kickPlayer,
  leaveRoom,
  regenerateRoomCode,
  rejectJoinRequest,
  requestHostTransfer,
  setPlayerReady,
  setRoomJoinOpen,
  updateGuestProfile,
  updateRoomSettings,
} from '../../services/api';
import { getErrorMessage } from '../../utils/errors';
import { ProfileEditor } from '../guest/ProfileEditor';
import { LobbyChatPanel } from './LobbyChatPanel';
import {
  ArrowLeftIcon,
  CheckIcon,
  CopyIcon,
  LockIcon,
  LockOpenIcon,
  LogOutIcon,
  RefreshCwIcon,
  UserPenIcon,
  UserPlusIcon,
  WifiIcon,
} from './lobbyIcons';
import { PlayerSlotCard } from './PlayerSlotCard';
import { RoomSettingsForm } from './RoomSettingsForm';
import { buildInviteLink, formatRemainingSeconds } from './roomHelpers';
import type {
  RoomTransientNotice,
  SocketConnectionState,
} from './useRoomSocket';

export interface LobbyScreenProps {
  guest: GuestIdentity;
  room: RoomState;
  connectionState: SocketConnectionState;
  socketError: string | null;
  pendingJoinRequests: PendingJoinRequest[];
  onRemovePendingJoinRequest: (requestId: string) => void;
  pendingHostTransfer: PendingHostTransfer | null;
  chatMessages: LobbyChatMessage[];
  isLoadingChat: boolean;
  countdown?: GameCountdownPayload | null;
  onStartMatch?: (roomId: string) => Promise<unknown>;
  notice: RoomTransientNotice | null;
  onClearNotice: () => void;
  onGuestUpdated?: (guest: GuestIdentity) => void;
  onRoomUpdated: (room: RoomState | null) => void;
}

function describeLobbyNotice(
  notice: RoomTransientNotice,
  guestId: string,
): string | null {
  switch (notice.type) {
    case 'host_transfer_accepted':
      return notice.toGuestId === guestId
        ? 'You are now the room host.'
        : 'Host ownership has been transferred.';
    case 'host_transfer_declined':
      return 'Host transfer request was declined.';
    case 'host_transfer_cancelled':
      return 'Pending host transfer was cancelled.';
    case 'host_transfer_expired':
      return 'Pending host transfer request expired.';
    case 'session_replaced':
      return 'This session is now active in another tab.';
    default:
      return null;
  }
}

export function LobbyScreen({
  guest,
  room,
  connectionState,
  socketError,
  pendingJoinRequests,
  onRemovePendingJoinRequest,
  pendingHostTransfer,
  chatMessages,
  isLoadingChat,
  countdown = null,
  onStartMatch,
  notice,
  onClearNotice,
  onGuestUpdated,
  onRoomUpdated,
}: LobbyScreenProps) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [isTogglingReady, setIsTogglingReady] = useState(false);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isStartingMatch, setIsStartingMatch] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [isProfileEditorOpen, setIsProfileEditorOpen] = useState(false);
  const [profileTriggerEl, setProfileTriggerEl] =
    useState<HTMLButtonElement | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'link' | null>(
    null,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isHost = room.hostId === guest.guestId;
  const selfPlayer =
    room.players.find((p) => p.guestId === guest.guestId) ?? null;
  const connectedCount = room.players.filter(
    (p) => p.connectionStatus === 'connected',
  ).length;
  const bothPlayersReady =
    room.players.length === 2 && room.players.every((p) => p.isReady);
  const isCountingDown =
    room.status === 'COUNTDOWN' || Boolean(countdown && !countdown.cancelled);
  const canStartMatch =
    isHost &&
    room.status === 'LOBBY' &&
    bothPlayersReady &&
    connectionState === 'connected' &&
    Boolean(onStartMatch) &&
    !isBusy &&
    !isSavingSettings &&
    !isTogglingReady &&
    !isStartingMatch;
  const incomingTransferForGuest =
    pendingHostTransfer && pendingHostTransfer.toGuestId === guest.guestId
      ? pendingHostTransfer
      : null;

  useEffect(() => {
    if (
      pendingJoinRequests.length === 0 &&
      !pendingHostTransfer &&
      !isCountingDown
    ) {
      return;
    }
    setNowMs(Date.now());
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => clearInterval(interval);
  }, [pendingJoinRequests.length, pendingHostTransfer, isCountingDown]);

  async function copyToClipboard(text: string, target: 'code' | 'link') {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      setTimeout(() => {
        setCopiedTarget((prev) => (prev === target ? null : prev));
      }, 2000);
    } catch {
      setActionError('Clipboard copy failed. You can copy the code manually.');
    }
  }

  async function runAction(fn: () => Promise<void>) {
    if (isBusy) {
      return;
    }
    setActionError(null);
    setIsBusy(true);
    try {
      await fn();
    } catch (error) {
      setActionError(getErrorMessage(error, 'Action failed.'));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleSaveSettings(nextSettings: RoomSettings) {
    if (isSavingSettings) {
      return;
    }
    setActionError(null);
    setIsSavingSettings(true);
    try {
      const updated = await updateRoomSettings(room.id, nextSettings);
      onRoomUpdated(updated);
    } catch (error) {
      setActionError(getErrorMessage(error, 'Failed to save settings.'));
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function handleStartMatch() {
    if (!onStartMatch || !canStartMatch) {
      return;
    }
    setActionError(null);
    setIsStartingMatch(true);
    try {
      await onStartMatch(room.id);
    } catch (error) {
      setActionError(getErrorMessage(error, 'Unable to start the match.'));
    } finally {
      setIsStartingMatch(false);
    }
  }

  async function handleToggleReady() {
    if (!selfPlayer || isTogglingReady || isBusy) {
      return;
    }
    setActionError(null);
    setIsTogglingReady(true);
    try {
      const updated = await setPlayerReady(room.id, !selfPlayer.isReady);
      onRoomUpdated(updated);
    } catch (error) {
      setActionError(getErrorMessage(error, 'Failed to update readiness.'));
    } finally {
      setIsTogglingReady(false);
    }
  }

  const noticeText = notice ? describeLobbyNotice(notice, guest.guestId) : null;
  const inviteLink = buildInviteLink(window.location.origin, room.code);

  return (
    <div className="studio-lobby" data-testid="lobby-screen">
      {/* Compact Unified Lobby Header */}
      <header className="studio-lobby__header">
        <div className="studio-lobby__header-left">
          <button
            type="button"
            className="studio-icon-btn"
            aria-label="Leave Room"
            title="Leave Room"
            disabled={isBusy}
            onClick={() => setConfirmingLeave(true)}
          >
            <ArrowLeftIcon size={18} />
          </button>
          <div className="studio-brand">
            <div className="studio-brand__mark" aria-hidden="true">
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
                <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
                <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
                <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
                <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
              </svg>
            </div>
            <h1 className="studio-brand__title" style={{ fontSize: '1.65rem' }}>
              Draw Battle
            </h1>
          </div>
        </div>

        {/* Grouped Room Code + Copy + Invite + Host Controls */}
        <div
          className="studio-lobby__code-pill"
          aria-label="Room code and invite controls"
        >
          <span className="studio-lobby__code-label">Code</span>
          <strong className="studio-lobby__code-value" data-testid="room-code">
            {room.code}
          </strong>
          <span className="studio-lobby__code-divider" aria-hidden="true" />
          <button
            type="button"
            className={`studio-icon-btn studio-icon-btn--sm ${
              copiedTarget === 'code' ? 'is-success' : ''
            }`}
            aria-label={
              copiedTarget === 'code' ? 'Room code copied' : 'Copy room code'
            }
            title={copiedTarget === 'code' ? 'Copied!' : 'Copy room code'}
            onClick={() => void copyToClipboard(room.code, 'code')}
          >
            {copiedTarget === 'code' ? (
              <CheckIcon size={15} />
            ) : (
              <CopyIcon size={15} />
            )}
          </button>
          <button
            type="button"
            className={`studio-icon-btn studio-icon-btn--sm studio-icon-btn--tertiary ${
              copiedTarget === 'link' ? 'is-success' : ''
            }`}
            aria-label={
              copiedTarget === 'link'
                ? 'Invite link copied'
                : 'Copy invite link'
            }
            title={copiedTarget === 'link' ? 'Link copied!' : 'Invite friend'}
            onClick={() => void copyToClipboard(inviteLink, 'link')}
          >
            {copiedTarget === 'link' ? (
              <CheckIcon size={15} />
            ) : (
              <UserPlusIcon size={15} />
            )}
          </button>
          {isHost ? (
            <>
              <button
                type="button"
                className="studio-icon-btn studio-icon-btn--sm"
                aria-label="Regenerate room code"
                title="Regenerate code"
                disabled={isBusy}
                onClick={() =>
                  void runAction(async () => {
                    const updated = await regenerateRoomCode(room.id);
                    onRoomUpdated(updated);
                  })
                }
              >
                <RefreshCwIcon size={15} />
              </button>
              <button
                type="button"
                className={`studio-icon-btn studio-icon-btn--sm ${
                  room.joinOpen ? '' : 'is-locked'
                }`}
                aria-label={
                  room.joinOpen ? 'Close room joining' : 'Open room joining'
                }
                title={room.joinOpen ? 'Close joining' : 'Open joining'}
                disabled={isBusy}
                onClick={() =>
                  void runAction(async () => {
                    const updated = await setRoomJoinOpen(
                      room.id,
                      !room.joinOpen,
                    );
                    onRoomUpdated(updated);
                  })
                }
              >
                {room.joinOpen ? (
                  <LockOpenIcon size={15} />
                ) : (
                  <LockIcon size={15} />
                )}
              </button>
            </>
          ) : null}
        </div>

        {/* Right: Join State, Connection Status, Profile & Leave */}
        <div className="studio-lobby__header-right">
          <StickerBadge
            tone={room.joinOpen ? 'primary' : 'neutral'}
            data-testid="join-open-badge"
          >
            {room.joinOpen ? 'Open' : 'Closed'}
          </StickerBadge>

          <span
            className="studio-lobby__conn-pill"
            title={`${connectedCount} / 2 Connected`}
            aria-label={`${connectedCount} of 2 players connected`}
          >
            <span
              className={`studio-lobby__dot ${
                connectionState === 'connected'
                  ? 'studio-lobby__dot--connected'
                  : 'studio-lobby__dot--disconnected'
              }`}
              aria-hidden="true"
            />
            <WifiIcon size={14} />
            <span className="studio-lobby__conn-text">{connectedCount}/2</span>
          </span>

          {room.status === 'LOBBY' ? (
            <button
              type="button"
              className="studio-icon-btn studio-icon-btn--sm"
              aria-label="Edit Profile"
              title="Edit Profile"
              disabled={isBusy}
              data-testid="edit-profile-btn"
              onClick={(event) => {
                setProfileTriggerEl(event.currentTarget);
                setIsProfileEditorOpen(true);
              }}
            >
              <UserPenIcon size={16} />
            </button>
          ) : null}

          {confirmingLeave ? (
            <div
              className="confirm-inline"
              role="group"
              aria-label="Confirm leave"
            >
              <StudioButton
                variant="danger"
                size="sm"
                disabled={isBusy}
                onClick={() =>
                  void runAction(async () => {
                    await leaveRoom(room.id);
                    onRoomUpdated(null);
                  })
                }
              >
                Confirm Leave
              </StudioButton>
              <StudioButton
                variant="neutral"
                size="sm"
                disabled={isBusy}
                onClick={() => setConfirmingLeave(false)}
              >
                Cancel
              </StudioButton>
            </div>
          ) : (
            <button
              type="button"
              className="studio-icon-btn studio-icon-btn--sm studio-icon-btn--danger"
              aria-label="Leave Room"
              title="Leave Room"
              disabled={isBusy}
              onClick={() => setConfirmingLeave(true)}
            >
              <LogOutIcon size={16} />
            </button>
          )}
        </div>
      </header>

      {/* Banners & Incoming Requests */}
      {socketError ? (
        <p className="studio-alert" role="alert">
          Realtime connection warning: {socketError}
        </p>
      ) : null}

      {actionError ? (
        <p className="studio-alert" role="alert">
          {actionError}
        </p>
      ) : null}

      {noticeText ? (
        <div className="studio-banner studio-banner--info" role="status">
          <span>{noticeText}</span>
          <StudioButton variant="neutral" size="sm" onClick={onClearNotice}>
            Dismiss
          </StudioButton>
        </div>
      ) : null}

      {isHost && pendingJoinRequests.length > 0 ? (
        <section
          className="prompt-stack"
          aria-label="Incoming join requests"
          data-testid="incoming-join-requests"
        >
          {pendingJoinRequests.map((req) => {
            const secondsLeft = formatRemainingSeconds(req.expiresAt, nowMs);
            return (
              <div key={req.requestId} className="studio-request-banner">
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: '10px' }}
                >
                  <MascotAvatar
                    avatar={req.requester.avatar}
                    size="sm"
                    alt=""
                  />
                  <span>
                    <strong>{req.requester.username}</strong> wants to join (
                    {secondsLeft}s)
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <StudioButton
                    variant="primary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() =>
                      void runAction(async () => {
                        const result = await approveJoinRequest(
                          room.id,
                          req.requestId,
                        );
                        onRemovePendingJoinRequest(req.requestId);
                        onRoomUpdated(result.room);
                      })
                    }
                  >
                    Approve
                  </StudioButton>
                  <StudioButton
                    variant="danger"
                    size="sm"
                    disabled={isBusy}
                    onClick={() =>
                      void runAction(async () => {
                        await rejectJoinRequest(room.id, req.requestId);
                        onRemovePendingJoinRequest(req.requestId);
                      })
                    }
                  >
                    Reject
                  </StudioButton>
                </div>
              </div>
            );
          })}
        </section>
      ) : null}

      {incomingTransferForGuest ? (
        <section
          className="studio-request-banner"
          aria-label="Host transfer confirmation"
          data-testid="incoming-host-transfer"
        >
          <span>
            The current host wants to transfer host ownership to you (
            {formatRemainingSeconds(incomingTransferForGuest.expiresAt, nowMs)}
            s).
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <StudioButton
              variant="primary"
              size="sm"
              disabled={isBusy}
              onClick={() =>
                void runAction(async () => {
                  const res = await acceptHostTransfer(
                    room.id,
                    incomingTransferForGuest.transferId,
                  );
                  onRoomUpdated(res.room);
                })
              }
            >
              Accept Host
            </StudioButton>
            <StudioButton
              variant="danger"
              size="sm"
              disabled={isBusy}
              onClick={() =>
                void runAction(async () => {
                  await declineHostTransfer(
                    room.id,
                    incomingTransferForGuest.transferId,
                  );
                })
              }
            >
              Decline
            </StudioButton>
          </div>
        </section>
      ) : null}

      {/* Center Arena: 8 cols (Players + VS + Settings) | 4 cols (Studio Chat) */}
      <div className="studio-lobby__grid">
        <div className="studio-lobby__left">
          <div
            className="studio-lobby__arena"
            aria-label={`Players (${room.players.length}/2)`}
          >
            <PlayerSlotCard
              slotNumber={1}
              player={room.players[0] ?? null}
              currentGuestId={guest.guestId}
              isCurrentGuestHost={isHost}
              isBusy={isBusy}
              hasPendingTransfer={Boolean(pendingHostTransfer)}
              onEditProfile={
                room.status === 'LOBBY'
                  ? () => setIsProfileEditorOpen(true)
                  : undefined
              }
              onKick={(targetGuestId) =>
                runAction(async () => {
                  const res = await kickPlayer(room.id, targetGuestId);
                  onRoomUpdated(res.room);
                })
              }
              onRequestHostTransfer={(targetGuestId) =>
                runAction(async () => {
                  await requestHostTransfer(room.id, targetGuestId);
                })
              }
            />

            <div className="studio-lobby__vs" aria-hidden="true">
              <span className="studio-lobby__vs-badge">VS</span>
            </div>

            <PlayerSlotCard
              slotNumber={2}
              player={room.players[1] ?? null}
              currentGuestId={guest.guestId}
              isCurrentGuestHost={isHost}
              isBusy={isBusy}
              hasPendingTransfer={Boolean(pendingHostTransfer)}
              onEditProfile={
                room.status === 'LOBBY'
                  ? () => setIsProfileEditorOpen(true)
                  : undefined
              }
              onKick={(targetGuestId) =>
                runAction(async () => {
                  const res = await kickPlayer(room.id, targetGuestId);
                  onRoomUpdated(res.room);
                })
              }
              onRequestHostTransfer={(targetGuestId) =>
                runAction(async () => {
                  await requestHostTransfer(room.id, targetGuestId);
                })
              }
            />
          </div>

          {isCountingDown ? (
            <div
              className="studio-banner studio-banner--info"
              role="status"
              data-testid="lobby-countdown-banner"
            >
              <span>
                Match starting in{' '}
                {countdown
                  ? formatRemainingSeconds(countdown.endsAt, nowMs)
                  : 5}
                s…
              </span>
            </div>
          ) : null}

          <RoomSettingsForm
            settings={room.settings}
            isHost={isHost}
            isSaving={isSavingSettings}
            onSaveSettings={handleSaveSettings}
          />
        </div>

        <LobbyChatPanel
          roomId={room.id}
          currentGuestId={guest.guestId}
          players={room.players}
          messages={chatMessages}
          isLoading={isLoadingChat}
          isConnected={connectionState === 'connected'}
        />
      </div>

      {/* Bottom Action Dock */}
      {selfPlayer ? (
        <footer className="studio-lobby__dock" data-testid="ready-bar">
          <span className="studio-lobby__dock-status">
            {bothPlayersReady
              ? 'All players ready • Sketchpads prepped'
              : selfPlayer.isReady
                ? 'You are ready. Waiting for opponent…'
                : 'Mark yourself ready when you are set.'}
          </span>
          <div className="studio-lobby__dock-actions">
            <StudioButton
              variant={selfPlayer.isReady ? 'neutral' : 'tertiary'}
              size="lg"
              disabled={isTogglingReady || isBusy || isStartingMatch}
              aria-pressed={selfPlayer.isReady}
              data-testid="ready-toggle-btn"
              onClick={() => void handleToggleReady()}
            >
              {isTogglingReady
                ? 'Updating…'
                : selfPlayer.isReady
                  ? 'Cancel Ready'
                  : 'Ready Up'}
            </StudioButton>
            {isHost ? (
              <StudioButton
                variant="primary"
                size="lg"
                disabled={!canStartMatch}
                data-testid="start-match-btn"
                onClick={() => void handleStartMatch()}
              >
                {isStartingMatch
                  ? 'Starting…'
                  : isCountingDown
                    ? 'Countdown Active…'
                    : 'Start Match'}
              </StudioButton>
            ) : null}
          </div>
        </footer>
      ) : null}

      <ProfileEditor
        isOpen={isProfileEditorOpen && room.status === 'LOBBY'}
        guest={guest}
        disabled={isBusy}
        returnFocusTo={profileTriggerEl}
        onClose={() => setIsProfileEditorOpen(false)}
        onSave={async (input) => {
          const result = await updateGuestProfile(input);
          onGuestUpdated?.(result.guest);
          if (result.room) {
            onRoomUpdated(result.room);
          }
        }}
      />
    </div>
  );
}
