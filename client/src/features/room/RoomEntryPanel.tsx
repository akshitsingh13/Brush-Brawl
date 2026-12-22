import {
  roomCodeSchema,
  type GuestIdentity,
  type PendingJoinRequest,
  type RoomState,
} from '@draw-battle/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  MascotAvatar,
  PaperCard,
  StickerBadge,
  StudioButton,
} from '../../components/ui';
import {
  createRoom,
  requestJoinRoom,
  updateGuestProfile,
} from '../../services/api';
import { getErrorMessage } from '../../utils/errors';
import { AVATAR_DISPLAY } from '../guest/avatarDisplay';
import { ProfileEditor } from '../guest/ProfileEditor';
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
  onGuestUpdated?: (guest: GuestIdentity) => void;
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
  onGuestUpdated,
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
  const [isProfileEditorOpen, setIsProfileEditorOpen] = useState(false);
  const [profileSuccessMessage, setProfileSuccessMessage] = useState<
    string | null
  >(null);
  const editProfileBtnRef = useRef<HTMLButtonElement | null>(null);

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
  const avatarMeta = AVATAR_DISPLAY[guest.avatar];

  return (
    <div className="studio-room-entry">
      <PaperCard variant="paper" shadow="sm" data-testid="guest-profile">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <MascotAvatar avatar={guest.avatar} size="md" ring="primary" />
            <div>
              <p
                style={{
                  margin: 0,
                  fontFamily: 'var(--font-display)',
                  fontSize: '1.5rem',
                  lineHeight: 1.1,
                }}
              >
                {guest.username}
              </p>
              <p
                style={{
                  margin: '2px 0 0',
                  fontSize: '0.8125rem',
                  color: 'var(--studio-muted)',
                }}
              >
                Mascot: {avatarMeta.mascotName}
              </p>
            </div>
          </div>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <StickerBadge tone="primary">Ready for Private Room</StickerBadge>
            <StudioButton
              ref={editProfileBtnRef}
              variant="neutral"
              size="sm"
              aria-label="Edit Profile"
              data-testid="home-edit-profile-btn"
              onClick={() => {
                setProfileSuccessMessage(null);
                setIsProfileEditorOpen(true);
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              <span>Edit Profile</span>
            </StudioButton>
          </div>
        </div>
      </PaperCard>

      {profileSuccessMessage ? (
        <div
          className="studio-banner studio-banner--success"
          role="status"
          data-testid="home-profile-saved-banner"
        >
          <span>{profileSuccessMessage}</span>
          <StudioButton
            variant="neutral"
            size="sm"
            onClick={() => setProfileSuccessMessage(null)}
          >
            Dismiss
          </StudioButton>
        </div>
      ) : null}

      {noticeText ? (
        <div className="studio-banner studio-banner--warning" role="status">
          <span>{noticeText}</span>
          <StudioButton variant="neutral" size="sm" onClick={onClearNotice}>
            Dismiss
          </StudioButton>
        </div>
      ) : null}

      <div className="studio-room-entry__grid">
        <PaperCard
          variant="canvas"
          shadow="md"
          radius="xl"
          className="studio-room-entry__card"
          aria-labelledby="create-room-heading"
        >
          <div>
            <StickerBadge tone="tertiary">Host a Match</StickerBadge>
            <h2
              id="create-room-heading"
              className="studio-section-title"
              style={{ marginTop: '12px' }}
            >
              Create Private Room
            </h2>
            <p className="studio-section-copy">
              Start a new 1v1 room, pick difficulty and timer, and share your
              6-character room code or invite link.
            </p>
          </div>
          <div
            style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
          >
            {createError ? (
              <p className="studio-alert" role="alert">
                {createError}
              </p>
            ) : null}
            <StudioButton
              variant="primary"
              size="lg"
              disabled={isCreating || isJoining}
              onClick={() => void handleCreateRoom()}
            >
              {isCreating ? 'Creating room…' : 'Create Room'}
            </StudioButton>
          </div>
        </PaperCard>

        <PaperCard
          variant="paper"
          shadow="md"
          radius="xl"
          className="studio-room-entry__card"
          aria-labelledby="join-room-heading"
        >
          <div>
            <StickerBadge tone="primary">Have a Code?</StickerBadge>
            <h2
              id="join-room-heading"
              className="studio-section-title"
              style={{ marginTop: '12px' }}
            >
              Join with Code
            </h2>
            <p className="studio-section-copy">
              Enter the 6-character code from your friend. The host approves
              your request to enter the lobby.
            </p>
          </div>

          <form
            className="studio-form"
            onSubmit={(e) => void handleJoinSubmit(e)}
          >
            <div className="studio-field">
              <label className="studio-label" htmlFor="room-code-input">
                Room Code
              </label>
              <input
                id="room-code-input"
                name="roomCode"
                type="text"
                className="studio-input studio-input--code"
                value={joinCode}
                onChange={(e) => {
                  setJoinCode(normalizeRoomCodeInput(e.target.value));
                  if (joinError) {
                    setJoinError(null);
                  }
                }}
                placeholder="ABC234"
                maxLength={6}
                autoComplete="off"
                spellCheck={false}
                disabled={Boolean(pendingRequest) || isJoining}
                aria-invalid={Boolean(joinError)}
              />
            </div>

            {joinError ? (
              <p className="studio-alert" role="alert">
                {joinError}
              </p>
            ) : null}

            {pendingRequest ? (
              <div
                className="studio-banner studio-banner--info"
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
              <p className="studio-alert" role="alert">
                Join request was declined by the host. Please wait until{' '}
                {new Date(
                  outgoingJoinOutcome.cooldownUntil,
                ).toLocaleTimeString()}{' '}
                before trying again.
              </p>
            ) : null}

            {outgoingJoinOutcome?.status === 'EXPIRED' ? (
              <p className="studio-alert" role="alert">
                Your join request expired after 30 seconds. You can send a new
                request.
              </p>
            ) : null}

            <StudioButton
              type="submit"
              variant="secondary"
              size="lg"
              disabled={isJoining || isCreating || Boolean(pendingRequest)}
            >
              {isJoining
                ? 'Requesting…'
                : pendingRequest
                  ? 'Request Pending…'
                  : 'Request to Join'}
            </StudioButton>
          </form>
        </PaperCard>
      </div>

      {onTryDemo ? (
        <PaperCard variant="warm" shadow="sm">
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
            }}
          >
            <span
              style={{ fontSize: '0.875rem', color: 'var(--studio-muted)' }}
            >
              Want to practice solo? Try a simulated 1-round Demo Mode preview.
            </span>
            <StudioButton
              variant="tertiary"
              size="sm"
              data-testid="try-demo-play-btn"
              onClick={onTryDemo}
            >
              Try Demo
            </StudioButton>
          </div>
        </PaperCard>
      ) : null}

      <ProfileEditor
        isOpen={isProfileEditorOpen}
        guest={guest}
        disabled={isCreating || isJoining}
        returnFocusTo={editProfileBtnRef.current}
        onClose={() => setIsProfileEditorOpen(false)}
        onSave={async (input) => {
          const result = await updateGuestProfile(input);
          onGuestUpdated?.(result.guest);
          setProfileSuccessMessage('Profile updated.');
        }}
      />
    </div>
  );
}
