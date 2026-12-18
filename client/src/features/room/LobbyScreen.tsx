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
import { AVATAR_DISPLAY } from '../guest/avatarDisplay';
import { ProfileEditor } from '../guest/ProfileEditor';
import { LobbyChatPanel } from './LobbyChatPanel';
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
    <div className="lobby-stack" data-testid="lobby-screen">
      <header className="lobby-header">
        <div>
          <p className="shell-badge">Private Lobby · {room.status}</p>
          <h1 className="shell-title">Draw Battle Lobby</h1>
        </div>

        <div className="lobby-header-actions">
          <span
            className={`status-pill ${
              connectionState === 'connected'
                ? 'status-pill--connected'
                : 'status-pill--disconnected'
            }`}
          >
            {connectionState === 'connected'
              ? '● Live Sync'
              : connectionState === 'connecting'
                ? '○ Connecting…'
                : '○ Reconnecting…'}
          </span>

          {room.status === 'LOBBY' ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isBusy}
              data-testid="edit-profile-btn"
              onClick={(event) => {
                setProfileTriggerEl(event.currentTarget);
                setIsProfileEditorOpen(true);
              }}
            >
              Edit Profile
            </button>
          ) : null}

          {confirmingLeave ? (
            <div
              className="confirm-inline"
              role="group"
              aria-label="Confirm leave"
            >
              <button
                type="button"
                className="btn btn-destructive btn-sm"
                disabled={isBusy}
                onClick={() =>
                  void runAction(async () => {
                    await leaveRoom(room.id);
                    onRoomUpdated(null);
                  })
                }
              >
                Confirm Leave
              </button>
              <button
                type="button"
                className="btn btn-tertiary btn-sm"
                disabled={isBusy}
                onClick={() => setConfirmingLeave(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-tertiary btn-sm"
              disabled={isBusy}
              onClick={() => setConfirmingLeave(true)}
            >
              Leave Room
            </button>
          )}
        </div>
      </header>

      {socketError ? (
        <p className="form-alert" role="alert">
          Realtime connection warning: {socketError}
        </p>
      ) : null}

      {actionError ? (
        <p className="form-alert" role="alert">
          {actionError}
        </p>
      ) : null}

      {noticeText ? (
        <div className="banner banner-info" role="status">
          <span>{noticeText}</span>
          <button
            type="button"
            className="btn btn-tertiary btn-sm"
            onClick={onClearNotice}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <section className="share-bar" aria-label="Room code and invite controls">
        <div className="share-code-block">
          <span className="share-label">Room Code</span>
          <strong className="share-code" data-testid="room-code">
            {room.code}
          </strong>
          <span
            className={`status-pill ${
              room.joinOpen ? 'status-pill--ready' : 'status-pill--not-ready'
            }`}
            data-testid="join-open-badge"
          >
            {room.joinOpen ? 'Joining Open' : 'Joining Closed'}
          </span>
        </div>

        <div className="share-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void copyToClipboard(room.code, 'code')}
          >
            {copiedTarget === 'code' ? 'Copied Code!' : 'Copy Code'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void copyToClipboard(inviteLink, 'link')}
          >
            {copiedTarget === 'link' ? 'Copied Link!' : 'Copy Invite Link'}
          </button>

          {isHost ? (
            <>
              <button
                type="button"
                className="btn btn-tertiary btn-sm"
                disabled={isBusy}
                onClick={() =>
                  void runAction(async () => {
                    const updated = await regenerateRoomCode(room.id);
                    onRoomUpdated(updated);
                  })
                }
              >
                Regenerate Code
              </button>
              <button
                type="button"
                className="btn btn-tertiary btn-sm"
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
                {room.joinOpen ? 'Close Joining' : 'Open Joining'}
              </button>
            </>
          ) : null}
        </div>
      </section>

      {isHost && pendingJoinRequests.length > 0 ? (
        <section
          className="prompt-stack"
          aria-label="Incoming join requests"
          data-testid="incoming-join-requests"
        >
          {pendingJoinRequests.map((req) => {
            const avatar = AVATAR_DISPLAY[req.requester.avatar];
            const secondsLeft = formatRemainingSeconds(req.expiresAt, nowMs);
            return (
              <div key={req.requestId} className="banner banner-request">
                <div className="request-info">
                  <span aria-hidden="true">{avatar.symbol}</span>
                  <span>
                    <strong>{req.requester.username}</strong> wants to join (
                    {secondsLeft}s)
                  </span>
                </div>
                <div className="request-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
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
                  </button>
                  <button
                    type="button"
                    className="btn btn-destructive btn-sm"
                    disabled={isBusy}
                    onClick={() =>
                      void runAction(async () => {
                        await rejectJoinRequest(room.id, req.requestId);
                        onRemovePendingJoinRequest(req.requestId);
                      })
                    }
                  >
                    Reject
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      ) : null}

      {incomingTransferForGuest ? (
        <section
          className="banner banner-request"
          aria-label="Host transfer confirmation"
          data-testid="incoming-host-transfer"
        >
          <span>
            The current host wants to transfer host ownership to you (
            {formatRemainingSeconds(incomingTransferForGuest.expiresAt, nowMs)}
            s).
          </span>
          <div className="request-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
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
            </button>
            <button
              type="button"
              className="btn btn-destructive btn-sm"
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
            </button>
          </div>
        </section>
      ) : null}

      <div className="lobby-grid">
        <section className="panel-card" aria-labelledby="players-heading">
          <h2 id="players-heading" className="panel-title">
            Players ({room.players.length}/2)
          </h2>
          <div className="player-slots-list">
            <PlayerSlotCard
              slotNumber={1}
              player={room.players[0] ?? null}
              currentGuestId={guest.guestId}
              isCurrentGuestHost={isHost}
              isBusy={isBusy}
              hasPendingTransfer={Boolean(pendingHostTransfer)}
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
            <PlayerSlotCard
              slotNumber={2}
              player={room.players[1] ?? null}
              currentGuestId={guest.guestId}
              isCurrentGuestHost={isHost}
              isBusy={isBusy}
              hasPendingTransfer={Boolean(pendingHostTransfer)}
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
              className="banner banner-info"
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

          {selfPlayer ? (
            <div className="ready-bar" data-testid="ready-bar">
              <span className="ready-bar-status">
                {bothPlayersReady
                  ? 'Both players are ready!'
                  : selfPlayer.isReady
                    ? 'You are ready. Waiting for opponent…'
                    : 'Mark yourself ready when you are set.'}
              </span>
              <div className="ready-bar-actions">
                <button
                  type="button"
                  className={`btn ${
                    selfPlayer.isReady ? 'btn-secondary' : 'btn-primary'
                  }`}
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
                </button>
                {isHost ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!canStartMatch}
                    data-testid="start-match-btn"
                    onClick={() => void handleStartMatch()}
                  >
                    {isStartingMatch
                      ? 'Starting…'
                      : isCountingDown
                        ? 'Countdown Active…'
                        : 'Start Match'}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>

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
