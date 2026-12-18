import {
  roomCodeSchema,
  type GuestIdentity,
  type PendingJoinRequest,
  type RoomState,
} from '@draw-battle/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { createRoom, requestJoinRoom } from '../../services/api';
import { getErrorMessage } from '../../utils/errors';
import { AVATAR_DISPLAY } from '../guest/avatarDisplay';
import { formatRemainingSeconds, normalizeRoomCodeInput } from './roomHelpers';
import type { OutgoingJoinOutcome, RoomTransientNotice } from './useRoomSocket';

export interface RoomEntryPanelProps {
  guest: GuestIdentity;
  initialInviteCode?: string;
  outgoingJoinOutcome: OutgoingJoinOutcome | null;
  onClearOutgoingJoinOutcome: () => void;
  notice: RoomTransientNotice | null;
  onClearNotice: () => void;
  onRoomCreated: (room: RoomState) => void;
  onTryDemo?: () => void;
}

function describeNotice(notice: RoomTransientNotice): string | null {
  switch (notice.type) {
    case 'kicked':
      return 'You were removed from the room by the host.';
    case 'room_closed':
      return notice.reason === 'inactive'
        ? 'The lobby closed after 15 minutes of inactivity.'
        : 'The room closed because all players left.';
    case 'session_replaced':
      return 'This session is now active in another tab.';
    default:
      return null;
  }
}

export function RoomEntryPanel({
  guest,
  initialInviteCode = '',
  outgoingJoinOutcome,
  onClearOutgoingJoinOutcome,
  notice,
  onClearNotice,
  onRoomCreated,
  onTryDemo,
}: RoomEntryPanelProps) {
  const [joinCode, setJoinCode] = useState(() =>
    normalizeRoomCodeInput(initialInviteCode),
  );
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [pendingRequest, setPendingRequest] =
    useState<PendingJoinRequest | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (initialInviteCode) {
      setJoinCode(normalizeRoomCodeInput(initialInviteCode));
    }
  }, [initialInviteCode]);

  useEffect(() => {
    if (
      outgoingJoinOutcome &&
      pendingRequest &&
      outgoingJoinOutcome.requestId === pendingRequest.requestId
    ) {
      setPendingRequest(null);
    }
  }, [outgoingJoinOutcome, pendingRequest]);

  useEffect(() => {
    if (!pendingRequest) {
      return;
    }
    setNowMs(Date.now());
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [pendingRequest]);

  const pendingSecondsLeft = pendingRequest
    ? formatRemainingSeconds(pendingRequest.expiresAt, nowMs)
    : 0;

  async function handleCreateRoom() {
    if (isCreating || isJoining) {
      return;
    }
    setCreateError(null);
    setIsCreating(true);
    try {
      const created = await createRoom();
      onClearNotice();
      onClearOutgoingJoinOutcome();
      onRoomCreated(created);
    } catch (error) {
      setCreateError(getErrorMessage(error, 'Unable to create room.'));
    } finally {
      setIsCreating(false);
    }
  }

  async function handleJoinSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isJoining || isCreating || pendingRequest) {
      return;
    }

    const parsed = roomCodeSchema.safeParse(joinCode);
    if (!parsed.success) {
      setJoinError(
        parsed.error.issues[0]?.message ??
          'Enter a valid 6-character room code.',
      );
      return;
    }

    setJoinError(null);
    onClearOutgoingJoinOutcome();
    setIsJoining(true);
    try {
      const pending = await requestJoinRoom(parsed.data);
      setPendingRequest(pending);
      setNowMs(Date.now());
    } catch (error) {
      setJoinError(getErrorMessage(error, 'Unable to send join request.'));
    } finally {
      setIsJoining(false);
    }
  }

  const noticeText = notice ? describeNotice(notice) : null;

  return (
    <div className="room-entry-stack">
      <div className="guest-summary" data-testid="guest-profile">
        <div className="guest-identity-pill">
          <span className="guest-identity-symbol" aria-hidden="true">
            {AVATAR_DISPLAY[guest.avatar].symbol}
          </span>
          <div>
            <p className="guest-identity-name">{guest.username}</p>
            <p className="guest-identity-meta">
              Avatar: {AVATAR_DISPLAY[guest.avatar].label}
            </p>
          </div>
        </div>
      </div>

      {noticeText ? (
        <div className="banner banner-warning" role="status">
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

      <div className="entry-grid">
        <section className="panel-card" aria-labelledby="create-room-heading">
          <h2 id="create-room-heading" className="panel-title">
            Create Private Room
          </h2>
          <p className="panel-copy">
            Start a new 1v1 room and invite a friend with your room code or
            link.
          </p>
          {createError ? (
            <p className="form-alert" role="alert">
              {createError}
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            disabled={isCreating || isJoining}
            onClick={() => void handleCreateRoom()}
          >
            {isCreating ? 'Creating room…' : 'Create Room'}
          </button>
        </section>

        <section className="panel-card" aria-labelledby="join-room-heading">
          <h2 id="join-room-heading" className="panel-title">
            Join with Code
          </h2>
          <p className="panel-copy">
            Enter the 6-character code from your friend. The host must approve
            your request.
          </p>

          <form
            className="join-form"
            onSubmit={(e) => void handleJoinSubmit(e)}
          >
            <div className="field">
              <label className="field-label" htmlFor="room-code-input">
                Room Code
              </label>
              <input
                id="room-code-input"
                name="roomCode"
                type="text"
                className="text-input code-input"
                value={joinCode}
                onChange={(e) => {
                  setJoinCode(normalizeRoomCodeInput(e.target.value));
                  if (joinError) {
                    setJoinError(null);
                  }
                }}
                placeholder="e.g. ABC234"
                maxLength={6}
                autoComplete="off"
                spellCheck={false}
                disabled={Boolean(pendingRequest) || isJoining}
                aria-invalid={Boolean(joinError)}
              />
            </div>

            {joinError ? (
              <p className="form-alert" role="alert">
                {joinError}
              </p>
            ) : null}

            {pendingRequest ? (
              <div
                className="banner banner-info"
                role="status"
                data-testid="join-pending-status"
              >
                <span>
                  Waiting for host approval for{' '}
                  <strong>{pendingRequest.roomCode}</strong> (
                  {pendingSecondsLeft}s)
                </span>
              </div>
            ) : null}

            {outgoingJoinOutcome?.status === 'REJECTED' ? (
              <p className="form-alert" role="alert">
                Join request was declined by the host. Please wait until{' '}
                {new Date(
                  outgoingJoinOutcome.cooldownUntil,
                ).toLocaleTimeString()}{' '}
                before trying again.
              </p>
            ) : null}

            {outgoingJoinOutcome?.status === 'EXPIRED' ? (
              <p className="form-alert" role="alert">
                Your join request expired after 30 seconds. You can send a new
                request.
              </p>
            ) : null}

            <button
              type="submit"
              className="btn btn-secondary"
              disabled={isJoining || isCreating || Boolean(pendingRequest)}
            >
              {isJoining
                ? 'Requesting…'
                : pendingRequest
                  ? 'Request Pending…'
                  : 'Request to Join'}
            </button>
          </form>
        </section>
      </div>

      {onTryDemo ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface,#FFFFFF)] px-4 py-3">
          <span className="text-xs text-[var(--db-ink-muted,#5A5672)]">
            Try a simulated 1-round solo preview without creating a room.
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            data-testid="try-demo-play-btn"
            onClick={onTryDemo}
          >
            Try Demo
          </button>
        </div>
      ) : null}
    </div>
  );
}
