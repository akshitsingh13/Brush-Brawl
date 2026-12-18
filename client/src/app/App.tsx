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
import { ActiveMatchScreen } from '../features/drawing/components/ActiveMatchScreen';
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

  const isWideView = Boolean(guest && !isRestoring);
  const screen = resolveAppScreen({ isRestoring, guest, room });

  return (
    <main className="shell">
      <section className={`shell-card ${isWideView ? 'shell-card--wide' : ''}`}>
        {screen === 'RESTORING' ? (
          <>
            <p className="shell-badge">Draw Battle · Guest Entry</p>
            <h1 className="shell-title">Draw Battle</h1>
            <p className="shell-status" aria-busy="true">
              Restoring guest session…
            </p>
          </>
        ) : screen === 'ACTIVE_MATCH' && guest && room ? (
          <ActiveMatchScreen
            guest={guest}
            room={room}
            socket={socket}
            connectionState={connectionState}
            initialActiveRound={activeRound}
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
            onRoomUpdated={setRoom}
          />
        ) : screen === 'ROOM_ENTRY' && guest ? (
          <>
            <p className="shell-badge">Draw Battle · Private Rooms</p>
            <h1 className="shell-title">Draw Battle</h1>
            <p className="shell-subtitle">
              Create a private 1v1 room or join with a friend&apos;s room code.
            </p>
            <RoomEntryPanel
              guest={guest}
              initialInviteCode={inviteCode}
              outgoingJoinOutcome={outgoingJoinOutcome}
              onClearOutgoingJoinOutcome={clearOutgoingJoinOutcome}
              notice={notice}
              onClearNotice={clearNotice}
              onRoomCreated={setRoom}
            />
          </>
        ) : (
          <>
            <p className="shell-badge">Draw Battle · Guest Entry</p>
            <h1 className="shell-title">Draw Battle</h1>
            <p className="shell-subtitle">
              Pick a username and avatar to jump into a 1v1 drawing battle.
            </p>
            <GuestEntryForm
              initialUsername={preferences.username}
              initialAvatar={preferences.avatar}
              initialError={restoreError}
              onSubmit={handleCreateGuest}
            />
          </>
        )}
      </section>
    </main>
  );
}
