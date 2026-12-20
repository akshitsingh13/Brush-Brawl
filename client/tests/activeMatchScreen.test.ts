import type {
  GameStartedPayload,
  GuestIdentity,
  RoomState,
} from '@draw-battle/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActiveMatchScreen } from '../src/features/drawing/components/ActiveMatchScreen.js';
import { MatchChatPanel } from '../src/features/drawing/components/MatchChatPanel.js';
import { MatchCompletionCard } from '../src/features/drawing/components/MatchCompletionCard.js';
import { MatchReactionBar } from '../src/features/drawing/components/MatchReactionBar.js';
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

  it('renders download/share controls for both revealed drawings in live mode and hides them in demo mode or before reveal is ready', () => {
    const players = makeActiveRoom().players;
    const readyState = {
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
            isBlank: true,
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

    const liveHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: readyState,
        players,
        currentGuestId: HOST_GUEST.guestId,
      }),
    );
    expect(liveHtml.match(/data-testid="download-drawing-btn"/g)).toHaveLength(
      2,
    );
    expect(liveHtml.match(/data-testid="share-drawing-btn"/g)).toHaveLength(2);
    expect(liveHtml).toContain('data-testid="share-variant-branded-btn"');
    expect(liveHtml).toContain('data-testid="share-variant-clean-btn"');
    expect(liveHtml).toContain('data-testid="copy-share-link-btn"');

    const demoHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: readyState,
        players,
        currentGuestId: HOST_GUEST.guestId,
        isDemoMode: true,
      }),
    );
    expect(demoHtml).not.toContain('data-testid="drawing-export-actions"');
    expect(demoHtml).not.toContain('data-testid="download-drawing-btn"');
    expect(demoHtml).not.toContain('data-testid="share-drawing-btn"');

    const loadingHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: { ...readyState, status: 'loading' },
        players,
        currentGuestId: HOST_GUEST.guestId,
      }),
    );
    expect(loadingHtml).not.toContain('data-testid="drawing-export-actions"');
  });

  it('renders MatchReactionBar and MatchCompletionCard rematch states (Play Again, waiting, accept/decline, declined/expired)', () => {
    const players = makeActiveRoom().players;

    const reactionHtml = renderToStaticMarkup(
      createElement(MatchReactionBar, {
        players,
        currentGuestId: HOST_GUEST.guestId,
        reactions: [
          {
            id: 'rx_1',
            roomId: 'room_1',
            fromGuestId: OPPONENT_GUEST.guestId,
            emoji: '🔥',
            sentAt: '2026-12-06T12:01:10.000Z',
          },
        ],
        isConnected: true,
        isSending: false,
        error: null,
        onSendReaction: () => {},
      }),
    );
    expect(reactionHtml).toContain('data-testid="match-reaction-bar"');
    expect(reactionHtml).toContain('data-testid="reaction-btn-👏"');
    expect(reactionHtml).toContain('🔥');
    expect(reactionHtml).toContain('GuestPlayer');

    const baseResult = {
      roomId: 'room_1',
      matchId: 'match_1',
      status: 'MATCH_COMPLETED' as const,
      winnerGuestId: HOST_GUEST.guestId,
      players: [
        { guestId: HOST_GUEST.guestId, totalScore: 200 },
        { guestId: OPPONENT_GUEST.guestId, totalScore: 150 },
      ],
      regularRoundsCompleted: 3,
      suddenDeathRoundsPlayed: 0,
      completedAt: '2026-12-06T12:05:00.000Z',
    };

    const playAgainHtml = renderToStaticMarkup(
      createElement(MatchCompletionCard, {
        currentGuestId: HOST_GUEST.guestId,
        players,
        matchResult: baseResult,
        onRequestRematch: () => {},
        onLeaveRoom: () => {},
      }),
    );
    expect(playAgainHtml).toContain('data-testid="play-again-btn"');

    const waitingHtml = renderToStaticMarkup(
      createElement(MatchCompletionCard, {
        currentGuestId: HOST_GUEST.guestId,
        players,
        matchResult: baseResult,
        rematch: {
          roomId: 'room_1',
          status: 'pending',
          requestedByGuestId: HOST_GUEST.guestId,
          acceptedGuestIds: [HOST_GUEST.guestId],
          expiresAt: new Date(Date.now() + 20_000).toISOString(),
        },
        onRequestRematch: () => {},
      }),
    );
    expect(waitingHtml).toContain('data-testid="rematch-waiting-banner"');
    expect(waitingHtml).not.toContain('data-testid="play-again-btn"');

    const promptHtml = renderToStaticMarkup(
      createElement(MatchCompletionCard, {
        currentGuestId: HOST_GUEST.guestId,
        players,
        matchResult: baseResult,
        rematch: {
          roomId: 'room_1',
          status: 'pending',
          requestedByGuestId: OPPONENT_GUEST.guestId,
          acceptedGuestIds: [OPPONENT_GUEST.guestId],
          expiresAt: new Date(Date.now() + 20_000).toISOString(),
        },
        onAcceptRematch: () => {},
        onDeclineRematch: () => {},
      }),
    );
    expect(promptHtml).toContain('data-testid="accept-rematch-btn"');
    expect(promptHtml).toContain('data-testid="decline-rematch-btn"');
    expect(promptHtml).toContain('GuestPlayer wants a rematch');
  });

  it('renders MatchChatPanel collapsed by default, preset-only during ROUND_ACTIVE/SUDDEN_DEATH, and full text+reporting during results', () => {
    const players = makeActiveRoom().players;

    const collapsedHtml = renderToStaticMarkup(
      createElement(MatchChatPanel, {
        roomId: 'room_1',
        roomStatus: 'ROUND_ACTIVE',
        currentGuestId: HOST_GUEST.guestId,
        players,
        chatMessages: [],
        presetMessages: [],
        isLoadingChat: false,
        isConnected: true,
      }),
    );
    expect(collapsedHtml).toContain('data-testid="match-chat-toggle-btn"');
    expect(collapsedHtml).not.toContain('data-testid="match-chat-body"');

    const activeHtml = renderToStaticMarkup(
      createElement(MatchChatPanel, {
        roomId: 'room_1',
        roomStatus: 'ROUND_ACTIVE',
        currentGuestId: HOST_GUEST.guestId,
        players,
        chatMessages: [],
        presetMessages: [
          {
            id: 'pm_1',
            roomId: 'room_1',
            senderGuestId: OPPONENT_GUEST.guestId,
            senderUsername: OPPONENT_GUEST.username,
            presetId: 'good_luck',
            text: 'Good luck!',
            sentAt: '2026-12-06T12:00:30.000Z',
          },
        ],
        isLoadingChat: false,
        isConnected: true,
        defaultExpanded: true,
      }),
    );
    expect(activeHtml).toContain('data-testid="preset-chat-mode"');
    expect(activeHtml).toContain('data-testid="preset-msg-btn-good_luck"');
    expect(activeHtml).toContain('Good luck!');
    expect(activeHtml).not.toContain('<input');

    const resultsHtml = renderToStaticMarkup(
      createElement(MatchChatPanel, {
        roomId: 'room_1',
        roomStatus: 'ROUND_RESULT',
        currentGuestId: HOST_GUEST.guestId,
        players,
        chatMessages: [
          {
            id: 'msg_1',
            roomId: 'room_1',
            senderGuestId: OPPONENT_GUEST.guestId,
            senderUsername: OPPONENT_GUEST.username,
            senderAvatar: OPPONENT_GUEST.avatar,
            text: 'Great match!',
            sentAt: '2026-12-06T12:02:00.000Z',
          },
        ],
        presetMessages: [],
        isLoadingChat: false,
        isConnected: true,
        defaultExpanded: true,
      }),
    );
    expect(resultsHtml).toContain('Great match!');
    expect(resultsHtml).toContain('Report');
    expect(resultsHtml).not.toContain('data-testid="preset-chat-mode"');

    const embeddedManyMessages = Array.from({ length: 12 }, (_, idx) => ({
      id: `pm_many_${idx}`,
      roomId: 'room_1',
      senderGuestId:
        idx % 2 === 0 ? HOST_GUEST.guestId : OPPONENT_GUEST.guestId,
      senderUsername:
        idx % 2 === 0 ? HOST_GUEST.username : OPPONENT_GUEST.username,
      presetId: 'good_luck' as const,
      text: `Message ${idx + 1}`,
      sentAt: `2026-12-06T12:00:${String(idx).padStart(2, '0')}.000Z`,
    }));

    const embeddedHtml = renderToStaticMarkup(
      createElement(MatchChatPanel, {
        roomId: 'room_1',
        roomStatus: 'ROUND_ACTIVE',
        currentGuestId: HOST_GUEST.guestId,
        players,
        chatMessages: [],
        presetMessages: embeddedManyMessages,
        isLoadingChat: false,
        isConnected: true,
        defaultExpanded: true,
        embedded: true,
      }),
    );
    expect(embeddedHtml).toContain('studio-quick-chat--embedded');
    expect(embeddedHtml).toContain('studio-quick-chat__feed');
    expect(embeddedHtml).toContain('Message 1');
    expect(embeddedHtml).toContain('Message 12');
    expect(embeddedHtml).toContain('You:');
    expect(embeddedHtml).toContain(`${OPPONENT_GUEST.username}:`);
  });

  it('renders MatchCompletionCard Return to Lobby button and 5-minute return-window banners', () => {
    const players = makeActiveRoom().players;
    const baseResult = {
      roomId: 'room_1',
      matchId: 'match_1',
      status: 'MATCH_COMPLETED' as const,
      winnerGuestId: HOST_GUEST.guestId,
      players: [
        { guestId: HOST_GUEST.guestId, totalScore: 200 },
        { guestId: OPPONENT_GUEST.guestId, totalScore: 150 },
      ],
      regularRoundsCompleted: 3,
      suddenDeathRoundsPlayed: 0,
      completedAt: '2026-12-06T12:05:00.000Z',
    };

    const defaultHtml = renderToStaticMarkup(
      createElement(MatchCompletionCard, {
        currentGuestId: HOST_GUEST.guestId,
        players,
        matchResult: baseResult,
        onReturnToLobby: () => {},
        onLeaveRoom: () => {},
      }),
    );
    expect(defaultHtml).toContain('data-testid="return-to-lobby-btn"');
    expect(defaultHtml).toContain('Return to Lobby');

    const waitingHtml = renderToStaticMarkup(
      createElement(MatchCompletionCard, {
        currentGuestId: HOST_GUEST.guestId,
        players,
        matchResult: baseResult,
        resultsReturn: {
          roomId: 'room_1',
          status: 'pending',
          returnedGuestIds: [HOST_GUEST.guestId],
          expiresAt: new Date(Date.now() + 240_000).toISOString(),
        },
        onReturnToLobby: () => {},
        nowMs: Date.now(),
      }),
    );
    expect(waitingHtml).toContain('data-testid="results-return-banner"');
    expect(waitingHtml).toContain('Waiting for opponent to return to lobby');
    expect(waitingHtml).not.toContain('data-testid="return-to-lobby-btn"');

    const opponentReturnedHtml = renderToStaticMarkup(
      createElement(MatchCompletionCard, {
        currentGuestId: HOST_GUEST.guestId,
        players,
        matchResult: baseResult,
        resultsReturn: {
          roomId: 'room_1',
          status: 'pending',
          returnedGuestIds: [OPPONENT_GUEST.guestId],
          expiresAt: new Date(Date.now() + 240_000).toISOString(),
        },
        onReturnToLobby: () => {},
        nowMs: Date.now(),
      }),
    );
    expect(opponentReturnedHtml).toContain('Opponent returned to the lobby');
    expect(opponentReturnedHtml).toContain('data-testid="return-to-lobby-btn"');
  });
});
