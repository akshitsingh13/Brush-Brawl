import type { CreateGuestRequest, GuestIdentity } from '@draw-battle/shared';
import { useEffect, useState } from 'react';
import { AVATAR_DISPLAY } from '../features/guest/avatarDisplay';
import { GuestEntryForm } from '../features/guest/GuestEntryForm';
import {
  readGuestPreferences,
  writeGuestPreferences,
} from '../features/guest/guestPreferences';
import { createGuestSession, fetchGuestSession } from '../services/api';

export default function App() {
  const [guest, setGuest] = useState<GuestIdentity | null>(null);
  const [isRestoring, setIsRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [preferences] = useState(() => readGuestPreferences());

  useEffect(() => {
    let cancelled = false;

    async function restore() {
      try {
        const restored = await fetchGuestSession();
        if (!cancelled) {
          setGuest(restored);
        }
      } catch (error) {
        if (!cancelled) {
          setRestoreError(
            error instanceof Error
              ? error.message
              : 'Could not check your previous guest session.',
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
    setGuest(created);
  }

  return (
    <main className="shell">
      <section className="shell-card">
        <p className="shell-badge">Draw Battle · Guest Entry</p>
        <h1 className="shell-title">Draw Battle</h1>

        {isRestoring ? (
          <p className="shell-status" aria-busy="true">
            Restoring guest session…
          </p>
        ) : guest ? (
          <div className="guest-summary" data-testid="guest-profile">
            <p className="shell-subtitle">
              Signed in as a guest and ready for private rooms.
            </p>
            <div className="guest-identity-pill">
              <span className="guest-identity-symbol" aria-hidden="true">
                {AVATAR_DISPLAY[guest.avatar].symbol}
              </span>
              <div>
                <p className="guest-identity-name">{guest.username}</p>
                <p className="guest-identity-meta">
                  Avatar: {AVATAR_DISPLAY[guest.avatar].label} · ID:{' '}
                  <code>{guest.guestId}</code>
                </p>
              </div>
            </div>
          </div>
        ) : (
          <>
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
