import type {
  GameCountdownPayload,
  GuestIdentity,
  LobbyChatMessage,
  PlayerState,
} from '@draw-battle/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NextRoundCountdown } from '../src/features/drawing/components/NextRoundCountdown.js';
import { MatchProgressionCoordinator } from '../src/features/drawing/hooks/useMatchProgression.js';
import { DrawingSyncController } from '../src/features/drawing/sync/DrawingSyncController.js';
import { ProfileEditor } from '../src/features/guest/ProfileEditor.js';
import { LobbyChatPanel } from '../src/features/room/LobbyChatPanel.js';

const GUEST: GuestIdentity = {
  guestId: 'guest_1',
  username: 'BrushHero',
  avatar: 'brush',
};

const PLAYERS: PlayerState[] = [
  {
    guestId: 'guest_1',
    username: 'BrushHero_New',
    avatar: 'palette',
    isHost: true,
    isReady: true,
    connectionStatus: 'connected',
    score: 80,
  },
  {
    guestId: 'guest_2',
    username: 'InkMaster',
    avatar: 'pencil',
    isHost: false,
    isReady: true,
    connectionStatus: 'connected',
    score: 75,
  },
];

describe('M6.7 Match UX Polish components', () => {
  it('renders NextRoundCountdown for regular rounds and Sudden Death with synchronized time', () => {
    const nowMs = Date.parse('2026-12-18T12:00:01.000Z');
    const regularCountdown: GameCountdownPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      secondsRemaining: 5,
      endsAt: '2026-12-18T12:00:05.000Z',
      cancelled: false,
      nextRoundNumber: 2,
      totalRegularRounds: 3,
      isSuddenDeath: false,
    };

    const regularHtml = renderToStaticMarkup(
      createElement(NextRoundCountdown, {
        countdown: regularCountdown,
        totalRegularRounds: 3,
        nowMs,
        players: PLAYERS,
      }),
    );

    expect(regularHtml).toContain('data-testid="next-round-countdown"');
    expect(regularHtml).toContain('Next Round Starting');
    expect(regularHtml).toContain('Round 2 of 3');
    expect(regularHtml).toContain('4s');
    expect(regularHtml).toContain('BrushHero_New');
    expect(regularHtml).toContain('InkMaster');

    const suddenDeathCountdown: GameCountdownPayload = {
      ...regularCountdown,
      nextRoundNumber: 4,
      isSuddenDeath: true,
    };

    const sdHtml = renderToStaticMarkup(
      createElement(NextRoundCountdown, {
        countdown: suddenDeathCountdown,
        totalRegularRounds: 3,
        nowMs,
      }),
    );

    expect(sdHtml).toContain('Sudden Death Tiebreaker');
    expect(sdHtml).toContain('Sudden Death · Round 4');
    expect(sdHtml).toContain('4s');
  });

  it('renders ProfileEditor only when open with current guest values', () => {
    const closedHtml = renderToStaticMarkup(
      createElement(ProfileEditor, {
        isOpen: false,
        guest: GUEST,
        onClose: () => undefined,
        onSave: async () => undefined,
      }),
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      createElement(ProfileEditor, {
        isOpen: true,
        guest: GUEST,
        onClose: () => undefined,
        onSave: async () => undefined,
      }),
    );

    expect(openHtml).toContain('data-testid="profile-editor"');
    expect(openHtml).toContain('data-testid="profile-username-input"');
    expect(openHtml).toContain('value="BrushHero"');
    expect(openHtml).toContain('data-testid="profile-avatar-brush"');
    expect(openHtml).toContain('data-testid="save-profile-btn"');
  });

  it('synchronizes updated player username and avatar in LobbyChatPanel', () => {
    const messages: LobbyChatMessage[] = [
      {
        id: 'msg_1',
        roomId: 'room_1',
        senderGuestId: 'guest_1',
        senderUsername: 'OldName',
        senderAvatar: 'brush',
        text: 'Ready!',
        createdAt: '2026-12-18T12:00:00.000Z',
      },
    ];

    const html = renderToStaticMarkup(
      createElement(LobbyChatPanel, {
        roomId: 'room_1',
        currentGuestId: 'guest_2',
        players: PLAYERS,
        messages,
        isLoading: false,
        isConnected: true,
      }),
    );

    expect(html).toContain('BrushHero_New');
    expect(html).not.toContain('OldName');
  });

  it('keeps DrawingSyncController.markLocked and MatchProgressionCoordinator.handleCountdownEvent idempotent', () => {
    const controller = new DrawingSyncController({ socket: null });
    controller.setRoundContext({ roomId: 'room_1', roundId: 'round_1' });
    let syncNotifications = 0;
    controller.subscribeState(() => {
      syncNotifications += 1;
    });
    syncNotifications = 0;

    controller.markLocked();
    controller.markLocked();
    controller.markLocked();
    expect(syncNotifications).toBe(1);

    const progression = new MatchProgressionCoordinator();
    progression.setScope('room_1', 'match_1');
    let progressionNotifications = 0;
    progression.subscribe(() => {
      progressionNotifications += 1;
    });

    const payload: GameCountdownPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      secondsRemaining: 5,
      endsAt: '2026-12-18T12:00:05.000Z',
      cancelled: false,
      nextRoundNumber: 2,
      totalRegularRounds: 3,
      isSuddenDeath: false,
    };

    progression.handleCountdownEvent(payload);
    progression.handleCountdownEvent({ ...payload });
    expect(progressionNotifications).toBe(1);
  });
});
