import type {
  CreateGuestRequest,
  GuestIdentity,
  RoomState,
} from '@draw-battle/shared';
import { useEffect, useState } from 'react';
import { getErrorMessage } from '../utils/errors';
import {
  MascotAvatar,
  PaperCard,
  StickerBadge,
  StudioButton,
  StudioShell,
} from '../components/ui';
import { LANDING_HERO_IMAGE } from '../features/landing/heroAssets';
import { GuestEntryForm } from '../features/guest/GuestEntryForm';
import {
  readGuestPreferences,
  writeGuestPreferences,
} from '../features/guest/guestPreferences';
import { PreferencesQuickBar } from '../features/preferences/SettingsModal';
import { AppPreferencesProvider } from '../features/preferences/useAppPreferences';
import { ActiveMatchScreen } from '../features/drawing/components/ActiveMatchScreen';
import { DemoMatchScreen } from '../features/demo/DemoMatchScreen';
import { LobbyScreen } from '../features/room/LobbyScreen';
import { RoomEntryPanel } from '../features/room/RoomEntryPanel';
import { extractInviteCode } from '../features/room/roomHelpers';
import { useRoomSocket } from '../features/room/useRoomSocket';
import { resolveAppScreen } from './appScreen';
import {
  createGuestSession,
  fetchCurrentRoom,
  fetchGuestSession,
} from '../services/api';

export default function App() {
  const [guest, setGuest] = useState<GuestIdentity | null>(null);
  const [initialRoom, setInitialRoom] = useState<RoomState | null>(null);
  const [isRestoring, setIsRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [preferences] = useState(() => readGuestPreferences());
  const [inviteCode] = useState(() =>
    typeof window !== 'undefined'
      ? extractInviteCode(window.location.search)
      : '',
  );

  const {
    room,
    setRoom,
    connectionState,
    socketError,
    pendingJoinRequests,
    removePendingJoinRequest,
    outgoingJoinOutcome,
    clearOutgoingJoinOutcome,
    pendingHostTransfer,
    chatMessages,
    presetMessages,
    isLoadingChat,
    socket,
    countdown,
    activeRound,
    startMatch,
    notice,
    clearNotice,
  } = useRoomSocket({
    guest,
    initialRoom,
  });

  async function restoreSession() {
    setRestoreError(null);
    setIsRestoring(true);
    try {
      const restored = await fetchGuestSession();
      setGuest(restored);
      if (restored) {
        const activeRoom = await fetchCurrentRoom();
        setInitialRoom(activeRoom);
      }
    } catch (error) {
      setRestoreError(
        getErrorMessage(error, 'Could not check your previous guest session.'),
      );
    } finally {
      setIsRestoring(false);
    }
  }

  useEffect(() => {
    let cancelled = false;

    async function restore() {
      try {
        const restored = await fetchGuestSession();
        if (cancelled) {
          return;
        }
        setGuest(restored);
        if (restored) {
          const activeRoom = await fetchCurrentRoom();
          if (!cancelled) {
            setInitialRoom(activeRoom);
          }
        }
      } catch (error) {
        if (!cancelled) {
          setRestoreError(
            getErrorMessage(
              error,
              'Could not check your previous guest session.',
            ),
          );
        }
      } finally {
        if (!cancelled) {
          setIsRestoring(false);
        }
      }
    }

    void restore();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreateGuest(input: CreateGuestRequest) {
    const created = await createGuestSession(input);
    writeGuestPreferences({
      username: created.username,
      avatar: created.avatar,
    });
    setRestoreError(null);
    setInitialRoom(null);
    setGuest(created);
  }

  function handleGuestUpdated(updated: GuestIdentity) {
    writeGuestPreferences({
      username: updated.username,
      avatar: updated.avatar,
    });
    setGuest(updated);
  }

  const hasSavedGuestPreferences = Boolean(preferences.username);
  const isWideView = isDemoMode || Boolean(guest && !isRestoring);
  const screen = resolveAppScreen({
    isRestoring,
    guest,
    room,
    countdown,
    hasSavedGuestPreferences,
  });

  const isD3StudioScreen =
    isDemoMode ||
    screen === 'RESTORING' ||
    screen === 'ROOM_ENTRY' ||
    screen === 'HOME' ||
    screen === 'LOBBY' ||
    screen === 'ACTIVE_MATCH';

  const studioHeader = (
    <>
      <div className="studio-brand">
        <div className="studio-brand__mark" aria-hidden="true">
          <svg
            width="24"
            height="24"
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
        <div className="studio-brand__text">
          <span className="studio-brand__title">Draw Battle</span>
          <span className="studio-brand__sub">2-Player Sketchbook Duel</span>
        </div>
      </div>
      <PreferencesQuickBar />
    </>
  );

  function focusGuestInput() {
    if (typeof document !== 'undefined') {
      const el = document.getElementById('guest-username');
      if (el instanceof HTMLInputElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
      }
    }
  }

  return (
    <AppPreferencesProvider>
      {isD3StudioScreen ? (
        <StudioShell
          header={
            isDemoMode || screen === 'LOBBY' || screen === 'ACTIVE_MATCH'
              ? undefined
              : studioHeader
          }
        >
          {isDemoMode ? (
            <>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  marginBottom: '8px',
                }}
              >
                <PreferencesQuickBar />
              </div>
              <DemoMatchScreen onExit={() => setIsDemoMode(false)} />
            </>
          ) : screen === 'ACTIVE_MATCH' && guest && room ? (
            <>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  marginBottom: '8px',
                }}
              >
                <PreferencesQuickBar />
              </div>
              <ActiveMatchScreen
                guest={guest}
                room={room}
                socket={socket}
                connectionState={connectionState}
                initialActiveRound={activeRound}
                initialCountdown={countdown}
                chatMessages={chatMessages}
                presetMessages={presetMessages}
                isLoadingChat={isLoadingChat}
                onRoomUpdated={setRoom}
              />
            </>
          ) : screen === 'LOBBY' && guest && room ? (
            <>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  marginBottom: '8px',
                }}
              >
                <PreferencesQuickBar />
              </div>
              <LobbyScreen
                guest={guest}
                room={room}
                connectionState={connectionState}
                socketError={socketError}
                pendingJoinRequests={pendingJoinRequests}
                onRemovePendingJoinRequest={removePendingJoinRequest}
                pendingHostTransfer={pendingHostTransfer}
                chatMessages={chatMessages}
                isLoadingChat={isLoadingChat}
                countdown={countdown}
                onStartMatch={startMatch}
                notice={notice}
                onClearNotice={clearNotice}
                onGuestUpdated={handleGuestUpdated}
                onRoomUpdated={setRoom}
              />
            </>
          ) : screen === 'RESTORING' ? (
            <div style={{ maxWidth: '520px', margin: '48px auto' }}>
              <PaperCard variant="paper" shadow="md" radius="xl">
                <StickerBadge tone="primary">Session Check</StickerBadge>
                <h1
                  className="studio-section-title"
                  style={{ marginTop: '12px' }}
                >
                  Draw Battle
                </h1>
                <p
                  className="studio-section-copy"
                  aria-busy="true"
                  style={{ marginTop: '8px' }}
                >
                  Checking your session…
                </p>
              </PaperCard>
            </div>
          ) : screen === 'ROOM_ENTRY' && guest ? (
            <RoomEntryPanel
              guest={guest}
              initialInviteCode={inviteCode}
              outgoingJoinOutcome={outgoingJoinOutcome}
              onClearOutgoingJoinOutcome={clearOutgoingJoinOutcome}
              notice={notice}
              onClearNotice={clearNotice}
              onRoomCreated={setRoom}
              onTryDemo={() => setIsDemoMode(true)}
            />
          ) : (
            <>
              <div className="studio-landing-grid">
                <div className="studio-landing-left">
                  <StickerBadge tone="tertiary">
                    2-Player Private Room Party Game
                  </StickerBadge>

                  <h1 className="studio-hero-title">
                    Same word.
                    <br />
                    <span className="studio-hero-accent">60 seconds.</span>
                    <br />
                    One AI judge.
                  </h1>

                  <p className="studio-hero-copy">
                    Grab a friend, hop into a private room with a 6-character
                    code, and race the clock to sketch the same surprise prompt.
                    Simultaneous reveal, live reactions, and bragging rights on
                    the line.
                  </p>

                  <div className="studio-hero-actions">
                    <StudioButton
                      variant="primary"
                      size="lg"
                      onClick={focusGuestInput}
                    >
                      Play Now
                    </StudioButton>
                    <StudioButton
                      variant="tertiary"
                      size="lg"
                      data-testid="try-demo-home-btn"
                      onClick={() => setIsDemoMode(true)}
                    >
                      Try Demo
                    </StudioButton>
                  </div>

                  <div className="studio-mascot-strip">
                    <div className="studio-mascot-stack">
                      <MascotAvatar avatar="crayon" size="md" alt="" />
                      <MascotAvatar avatar="pencil" size="md" alt="" />
                      <MascotAvatar avatar="palette" size="md" alt="" />
                      <MascotAvatar avatar="eraser" size="md" alt="" />
                    </div>
                    <span className="studio-mascot-strip__text">
                      8 hand-illustrated mascots • Instant browser play
                    </span>
                  </div>
                </div>

                <div className="studio-landing-right">
                  <PaperCard
                    variant="canvas"
                    shadow="md"
                    radius="xl"
                    className="studio-hero-frame"
                  >
                    <div className="studio-hero-media">
                      <img
                        src={LANDING_HERO_IMAGE.src}
                        alt={LANDING_HERO_IMAGE.alt}
                        className="studio-hero-media__img"
                      />
                      <div className="studio-hero-media__top">
                        <StickerBadge tone="neutral">
                          <MascotAvatar avatar="crayon" size="sm" alt="" />
                          <span>Crayon Bear • 94 pts</span>
                        </StickerBadge>
                        <StickerBadge tone="secondary">VS</StickerBadge>
                        <StickerBadge tone="neutral">
                          <span>Specs Cat • 89 pts</span>
                          <MascotAvatar avatar="pencil" size="sm" alt="" />
                        </StickerBadge>
                      </div>
                      <div className="studio-hero-media__bottom">
                        <StickerBadge tone="tertiary">
                          Prompt: &ldquo;Rollerblading Taco&rdquo;
                        </StickerBadge>
                      </div>
                    </div>
                  </PaperCard>

                  <PaperCard variant="paper" shadow="md" radius="xl">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        marginBottom: '12px',
                      }}
                    >
                      <h2 className="studio-section-title">Jump In as Guest</h2>
                      {restoreError ? (
                        <StudioButton
                          variant="neutral"
                          size="sm"
                          data-testid="retry-restore-btn"
                          onClick={() => void restoreSession()}
                        >
                          Retry Session Check
                        </StudioButton>
                      ) : null}
                    </div>
                    <GuestEntryForm
                      initialUsername={preferences.username}
                      initialAvatar={preferences.avatar}
                      initialError={restoreError}
                      onSubmit={handleCreateGuest}
                    />
                  </PaperCard>
                </div>
              </div>

              <section
                id="how-to-play"
                aria-label="Quick overview"
                className="studio-steps-strip"
              >
                <PaperCard
                  variant="paper"
                  shadow="sm"
                  className="studio-step-card"
                >
                  <span className="studio-step-num studio-step-num--primary">
                    1
                  </span>
                  <div>
                    <h2 className="studio-step-title">Enter a Private Room</h2>
                    <p className="studio-step-copy">
                      Pick your mascot, share a 6-character code, and set rounds
                      &amp; timer.
                    </p>
                  </div>
                </PaperCard>
                <PaperCard
                  variant="paper"
                  shadow="sm"
                  className="studio-step-card"
                >
                  <span className="studio-step-num studio-step-num--secondary">
                    2
                  </span>
                  <div>
                    <h2 className="studio-step-title">Draw Blind &amp; Fast</h2>
                    <p className="studio-step-copy">
                      Both friends sketch the exact same random prompt before
                      time runs out.
                    </p>
                  </div>
                </PaperCard>
                <PaperCard
                  variant="paper"
                  shadow="sm"
                  className="studio-step-card"
                >
                  <span className="studio-step-num studio-step-num--tertiary">
                    3
                  </span>
                  <div>
                    <h2 className="studio-step-title">Reveal &amp; AI Score</h2>
                    <p className="studio-step-copy">
                      Flip both canvases at once, send reactions, and let the AI
                      crown a winner.
                    </p>
                  </div>
                </PaperCard>
              </section>
            </>
          )}
        </StudioShell>
      ) : (
        <main className="shell">
          <section
            className={`shell-card ${isWideView ? 'shell-card--wide' : ''}`}
          >
            <div className="mb-3 flex justify-end">
              <PreferencesQuickBar />
            </div>
            {isDemoMode ? (
              <DemoMatchScreen onExit={() => setIsDemoMode(false)} />
            ) : null}
          </section>
        </main>
      )}
    </AppPreferencesProvider>
  );
}
