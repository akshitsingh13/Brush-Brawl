import type {
  CreateGuestRequest,
  GuestIdentity,
  RoomState,
} from '@draw-battle/shared';
import { useEffect, useState } from 'react';
import { getErrorMessage } from '../utils/errors';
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

  return (
    <AppPreferencesProvider>
      <main className="shell">
        <section
          className={`shell-card ${isWideView ? 'shell-card--wide' : ''}`}
        >
          <div className="mb-3 flex justify-end">
            <PreferencesQuickBar />
          </div>
          {isDemoMode ? (
            <DemoMatchScreen onExit={() => setIsDemoMode(false)} />
          ) : screen === 'RESTORING' ? (
            <>
              <p className="shell-badge">Draw Battle · Session Check</p>
              <h1 className="shell-title">Draw Battle</h1>
              <p className="shell-status" aria-busy="true">
                Checking your session…
              </p>
            </>
          ) : screen === 'ACTIVE_MATCH' && guest && room ? (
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
          ) : screen === 'LOBBY' && guest && room ? (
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
          ) : screen === 'ROOM_ENTRY' && guest ? (
            <>
              <p className="shell-badge">Draw Battle · Private Rooms</p>
              <h1 className="shell-title">Draw Battle</h1>
              <p className="shell-subtitle">
                Create a private 1v1 room or join with a friend&apos;s room
                code.
              </p>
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
            </>
          ) : (
            <>
              <p className="shell-badge">Draw Battle · Guest Entry</p>
              <h1 className="shell-title">Draw Battle</h1>
              <p className="shell-subtitle">
                Pick a username and avatar to jump into a 1v1 drawing battle.
              </p>
              {restoreError ? (
                <div className="mb-3 flex justify-end">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    data-testid="retry-restore-btn"
                    onClick={() => void restoreSession()}
                  >
                    Retry Session Check
                  </button>
                </div>
              ) : null}
              <GuestEntryForm
                initialUsername={preferences.username}
                initialAvatar={preferences.avatar}
                initialError={restoreError}
                onSubmit={handleCreateGuest}
              />
              <div className="mt-4 flex items-center justify-between gap-3 border-t border-[var(--db-border,#E5E7EB)] pt-4">
                <span className="text-xs text-[var(--db-ink-muted,#5A5672)]">
                  Want to test the canvas and judging first?
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  data-testid="try-demo-home-btn"
                  onClick={() => setIsDemoMode(true)}
                >
                  Try Demo
                </button>
              </div>
            </>
          )}
        </section>
      </main>
    </AppPreferencesProvider>
  );
}
