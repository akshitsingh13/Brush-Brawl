import type {
  GameStartedPayload,
  GuestIdentity,
  RoomState,
} from '@draw-battle/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActiveMatchScreen } from '../src/features/drawing/components/ActiveMatchScreen.js';
import { MatchCompletionCard } from '../src/features/drawing/components/MatchCompletionCard.js';
import { RoundRevealPanel } from '../src/features/drawing/components/RoundRevealPanel.js';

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

const ACTIVE_ROUND: GameStartedPayload = {
  roomId: 'room_1',
  matchId: 'match_1',
  roundId: 'round_1',
  roundNumber: 1,
  totalRegularRounds: 3,
  isSuddenDeath: false,
  targetWord: 'telescope',
  startedAt: new Date(Date.now() - 10_000).toISOString(),
  endsAt: new Date(Date.now() + 50_000).toISOString(),
};

function makeActiveRoom(overrides?: Partial<RoomState>): RoomState {
  return {
    id: 'room_1',
    code: 'ACT234',
    status: 'ROUND_ACTIVE',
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

describe('ActiveMatchScreen rendering for host and guest', () => {
  it('renders the drawing workspace, same active round word, timer, and Submit Drawing button for both host and guest', () => {
    const room = makeActiveRoom();

    const hostHtml = renderToStaticMarkup(
      createElement(ActiveMatchScreen, {
        guest: HOST_GUEST,
        room,
        socket: null,
        connectionState: 'connected',
        initialActiveRound: ACTIVE_ROUND,
      }),
    );
    const guestHtml = renderToStaticMarkup(
      createElement(ActiveMatchScreen, {
        guest: OPPONENT_GUEST,
        room,
        socket: null,
        connectionState: 'connected',
        initialActiveRound: ACTIVE_ROUND,
      }),
    );

    for (const html of [hostHtml, guestHtml]) {
      expect(html).toContain('data-testid="active-match-screen"');
      expect(html).toContain('Draw: telescope');
      expect(html).toContain('Round 1 of 3');
      expect(html).toContain('data-testid="round-timer-display"');
      expect(html).toContain('data-testid="submit-drawing-btn"');
      expect(html).toContain('data-testid="match-drawing-workspace"');
    }
  });

  it('renders the drawing workspace for SUDDEN_DEATH when a valid active round exists', () => {
    const sdRoom = makeActiveRoom({ status: 'SUDDEN_DEATH' });
    const sdRound: GameStartedPayload = {
      ...ACTIVE_ROUND,
      roundNumber: 4,
      isSuddenDeath: true,
    };

    const html = renderToStaticMarkup(
      createElement(ActiveMatchScreen, {
        guest: HOST_GUEST,
        room: sdRoom,
        socket: null,
        connectionState: 'connected',
        initialActiveRound: sdRound,
      }),
    );

    expect(html).toContain('Sudden Death · Round 4');
    expect(html).toContain('data-testid="match-drawing-workspace"');
  });

  it('never blindly renders DrawingWorkspace when active round is missing or in EVALUATING / MATCH_COMPLETED', () => {
    const missingRoundHtml = renderToStaticMarkup(
      createElement(ActiveMatchScreen, {
        guest: HOST_GUEST,
        room: makeActiveRoom({ status: 'ROUND_ACTIVE' }),
        socket: null,
        connectionState: 'connected',
        initialActiveRound: null,
      }),
    );
    expect(missingRoundHtml).not.toContain(
      'data-testid="match-drawing-workspace"',
    );
    expect(missingRoundHtml).toContain(
      'data-testid="round-unavailable-status"',
    );

    const evaluatingHtml = renderToStaticMarkup(
      createElement(ActiveMatchScreen, {
        guest: HOST_GUEST,
        room: makeActiveRoom({ status: 'EVALUATING' }),
        socket: null,
        connectionState: 'connected',
        initialActiveRound: null,
        onRoomUpdated: () => {},
      }),
    );
    expect(evaluatingHtml).not.toContain(
      'data-testid="match-drawing-workspace"',
    );
    expect(evaluatingHtml).not.toContain('ROUND_ACTIVE');
    expect(evaluatingHtml).not.toContain('Waiting for active round details');
    expect(evaluatingHtml).toContain('data-testid="reveal-pending-status"');

    const completedHtml = renderToStaticMarkup(
      createElement(ActiveMatchScreen, {
        guest: HOST_GUEST,
        room: makeActiveRoom({ status: 'MATCH_COMPLETED' }),
        socket: null,
        connectionState: 'connected',
        initialActiveRound: null,
      }),
    );
    expect(completedHtml).not.toContain(
      'data-testid="match-drawing-workspace"',
    );
    expect(completedHtml).toContain('data-testid="match-result-loading"');
  });

  it('renders Opponent fallback instead of raw guestId and renders Leave Room on MatchCompletionCard', () => {
    const html = renderToStaticMarkup(
      createElement(MatchCompletionCard, {
        currentGuestId: 'guest_host',
        players: [makeActiveRoom().players[0]],
        matchResult: {
          roomId: 'room_1',
          matchId: 'match_1',
          status: 'MATCH_COMPLETED',
          winnerGuestId: 'cmxc5l92h0002q7j2n5hie64m',
          players: [
            { guestId: 'guest_host', totalScore: 0 },
            { guestId: 'cmxc5l92h0002q7j2n5hie64m', totalScore: 0 },
          ],
          regularRoundsCompleted: 1,
          suddenDeathRoundsPlayed: 0,
          completedAt: '2026-12-06T12:00:00.000Z',
        },
        onLeaveRoom: () => {},
      }),
    );

    expect(html).toContain('Opponent Wins');
    expect(html).not.toContain('cmxc5l92h0002q7j2n5hie64m');
    expect(html).toContain('data-testid="leave-completed-room-btn"');
    expect(html).toContain('Leave Room');
  });

  it('renders RoundRevealPanel with round winner, tie, final scores only, and MatchCompletionCard draw/Sudden Death states', () => {
    const players = makeActiveRoom().players;
    const baseRevealState = {
      status: 'ready' as const,
      reveal: {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        isSuddenDeath: false,
        targetWord: 'telescope',
        revealedAt: '2026-12-06T12:01:00.000Z',
        drawings: [
          {
            submissionId: 'sub_1',
            guestId: HOST_GUEST.guestId,
            isBlank: false,
          },
          {
            submissionId: 'sub_2',
            guestId: OPPONENT_GUEST.guestId,
            isBlank: true,
          },
        ],
      },
      artifactsBySubmissionId: {},
      error: null,
    };

    const winHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: baseRevealState,
        players,
        currentGuestId: HOST_GUEST.guestId,
        roundResult: {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          roundNumber: 1,
          isSuddenDeath: false,
          targetWord: 'telescope',
          nextMatchStatus: 'ROUND_RESULT',
          evaluatedAt: '2026-12-06T12:01:05.000Z',
          results: [
            {
              guestId: HOST_GUEST.guestId,
              roundScore: 84,
              cumulativeScore: 84,
              isBlank: false,
              imageUrl: null,
            },
            {
              guestId: OPPONENT_GUEST.guestId,
              roundScore: 0,
              cumulativeScore: 0,
              isBlank: true,
              imageUrl: null,
            },
          ],
        },
      }),
    );

    expect(winHtml).toContain('You won this round');
    expect(winHtml).toContain('Round: 84 / 100');
    expect(winHtml).toContain('Total: 84');
    expect(winHtml).toContain('Round Leader');
    expect(winHtml).not.toContain('Recognizability');

    const tieHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: baseRevealState,
        players,
        currentGuestId: HOST_GUEST.guestId,
        roundResult: {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          roundNumber: 1,
          isSuddenDeath: false,
          targetWord: 'telescope',
          nextMatchStatus: 'ROUND_RESULT',
          evaluatedAt: '2026-12-06T12:01:05.000Z',
          results: [
            {
              guestId: HOST_GUEST.guestId,
              roundScore: 70,
              cumulativeScore: 70,
              isBlank: false,
              imageUrl: null,
            },
            {
              guestId: OPPONENT_GUEST.guestId,
              roundScore: 70,
              cumulativeScore: 70,
              isBlank: false,
              imageUrl: null,
            },
          ],
        },
      }),
    );

    expect(tieHtml).toContain('Round Tied');
    expect(tieHtml).toContain('Round Tie');

    const drawMatchHtml = renderToStaticMarkup(
      createElement(MatchCompletionCard, {
        currentGuestId: HOST_GUEST.guestId,
        players,
        matchResult: {
          roomId: 'room_1',
          matchId: 'match_1',
          status: 'MATCH_COMPLETED',
          winnerGuestId: null,
          players: [
            { guestId: HOST_GUEST.guestId, totalScore: 150 },
            { guestId: OPPONENT_GUEST.guestId, totalScore: 150 },
          ],
          regularRoundsCompleted: 3,
          suddenDeathRoundsPlayed: 1,
          completedAt: '2026-12-06T12:05:00.000Z',
        },
      }),
    );

    expect(drawMatchHtml).toContain('Match Draw');
    expect(drawMatchHtml).toContain('1 Sudden Death Round');
    expect(drawMatchHtml).toContain('150');
  });
});
