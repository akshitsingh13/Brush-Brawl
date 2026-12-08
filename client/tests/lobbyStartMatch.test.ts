import type {
  GameCountdownPayload,
  GuestIdentity,
  RoomState,
} from '@draw-battle/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LobbyScreen } from '../src/features/room/LobbyScreen.js';

const HOST_GUEST: GuestIdentity = {
  guestId: 'guest_host',
  username: 'HostPlayer',
  avatar: 'brush',
};

const OPPONENT_GUEST: GuestIdentity = {
  guestId: 'guest_2',
  username: 'GuestPlayer',
  avatar: 'pencil',
};

function makeTwoPlayerRoom(overrides?: Partial<RoomState>): RoomState {
  return {
    id: 'room_1',
    code: 'ABC234',
    status: 'LOBBY',
    settings: {
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
    },
    players: [
      {
        guestId: HOST_GUEST.guestId,
        username: HOST_GUEST.username,
        avatar: HOST_GUEST.avatar,
        isHost: true,
        isReady: true,
        connectionStatus: 'connected',
      },
      {
        guestId: OPPONENT_GUEST.guestId,
        username: OPPONENT_GUEST.username,
        avatar: OPPONENT_GUEST.avatar,
        isHost: false,
        isReady: true,
        connectionStatus: 'connected',
      },
    ],
    hostId: HOST_GUEST.guestId,
    joinOpen: false,
    ...overrides,
  };
}

describe('LobbyScreen Start Match visibility and state', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:5173' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const baseProps = {
    connectionState: 'connected' as const,
    socketError: null,
    pendingJoinRequests: [],
    onRemovePendingJoinRequest: vi.fn(),
    pendingHostTransfer: null,
    chatMessages: [],
    isLoadingChat: false,
    notice: null,
    onClearNotice: vi.fn(),
    onRoomUpdated: vi.fn(),
    onStartMatch: vi.fn(async () => ({})),
  };

  it('shows an enabled Start Match button to the host when both players are connected and ready', () => {
    const html = renderToStaticMarkup(
      createElement(LobbyScreen, {
        ...baseProps,
        guest: HOST_GUEST,
        room: makeTwoPlayerRoom(),
      }),
    );

    expect(html).toContain('data-testid="start-match-btn"');
    expect(html).toContain('>Start Match</button>');
    expect(html).not.toMatch(/data-testid="start-match-btn"[^>]*disabled/);
  });

  it('disables Start Match for the host when either player is not ready or socket is disconnected', () => {
    const notReadyRoom = makeTwoPlayerRoom({
      players: [
        {
          guestId: HOST_GUEST.guestId,
          username: HOST_GUEST.username,
          avatar: HOST_GUEST.avatar,
          isHost: true,
          isReady: true,
          connectionStatus: 'connected',
        },
        {
          guestId: OPPONENT_GUEST.guestId,
          username: OPPONENT_GUEST.username,
          avatar: OPPONENT_GUEST.avatar,
          isHost: false,
          isReady: false,
          connectionStatus: 'connected',
        },
      ],
    });

    const notReadyHtml = renderToStaticMarkup(
      createElement(LobbyScreen, {
        ...baseProps,
        guest: HOST_GUEST,
        room: notReadyRoom,
      }),
    );
    expect(notReadyHtml).toContain('data-testid="start-match-btn"');
    expect(notReadyHtml).toMatch(
      /disabled=""[^>]*data-testid="start-match-btn"|data-testid="start-match-btn"[^>]*disabled/,
    );

    const disconnectedHtml = renderToStaticMarkup(
      createElement(LobbyScreen, {
        ...baseProps,
        connectionState: 'disconnected',
        guest: HOST_GUEST,
        room: makeTwoPlayerRoom(),
      }),
    );
    expect(disconnectedHtml).toMatch(
      /disabled=""[^>]*data-testid="start-match-btn"|data-testid="start-match-btn"[^>]*disabled/,
    );
  });

  it('never renders a Start Match button for the non-host guest', () => {
    const html = renderToStaticMarkup(
      createElement(LobbyScreen, {
        ...baseProps,
        guest: OPPONENT_GUEST,
        room: makeTwoPlayerRoom(),
      }),
    );

    expect(html).not.toContain('data-testid="start-match-btn"');
    expect(html).not.toContain('Start Match');
  });

  it('renders the synchronized countdown banner for both host and guest during COUNTDOWN', () => {
    const countdown: GameCountdownPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      secondsRemaining: 5,
      endsAt: new Date(Date.now() + 5_000).toISOString(),
      cancelled: false,
    };
    const countdownRoom = makeTwoPlayerRoom({ status: 'COUNTDOWN' });

    const hostHtml = renderToStaticMarkup(
      createElement(LobbyScreen, {
        ...baseProps,
        guest: HOST_GUEST,
        room: countdownRoom,
        countdown,
      }),
    );
    const guestHtml = renderToStaticMarkup(
      createElement(LobbyScreen, {
        ...baseProps,
        guest: OPPONENT_GUEST,
        room: countdownRoom,
        countdown,
      }),
    );

    expect(hostHtml).toContain('data-testid="lobby-countdown-banner"');
    expect(guestHtml).toContain('data-testid="lobby-countdown-banner"');
    expect(guestHtml).not.toContain('data-testid="start-match-btn"');
  });
});
