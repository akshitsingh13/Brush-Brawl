import {
  SOCKET_EVENTS,
  type PlayerState,
  type RoundEvaluationStatusPayload,
  type RoundResultPayload,
  type RoundRevealPayload,
} from '@draw-battle/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RoundRevealPanel } from '../src/features/drawing/components/RoundRevealPanel.js';
import { EvaluationStatusCoordinator } from '../src/features/drawing/hooks/useEvaluationStatus.js';
import { MatchRecoveryCoordinator } from '../src/features/drawing/hooks/useMatchRecovery.js';
import { RoundRevealCoordinator } from '../src/features/drawing/hooks/useRoundReveal.js';

const PLAYERS: ReadonlyArray<PlayerState> = [
  {
    guestId: 'guest_1',
    username: 'Alice',
    avatar: 'brush',
    isHost: true,
    isReady: true,
    connectionStatus: 'connected',
  },
  {
    guestId: 'guest_2',
    username: 'Bob',
    avatar: 'pencil',
    isHost: false,
    isReady: true,
    connectionStatus: 'connected',
  },
];

const REVEAL_PAYLOAD: RoundRevealPayload = {
  roomId: 'room_1',
  matchId: 'match_1',
  roundId: 'round_1',
  roundNumber: 1,
  isSuddenDeath: false,
  targetWord: 'lighthouse',
  revealedAt: '2026-12-17T02:00:00.000Z',
  drawings: [
    {
      guestId: 'guest_1',
      submissionId: 'sub_1',
      isBlank: true,
      artifactRef: null,
      submittedAt: '2026-12-17T02:00:00.000Z',
    },
    {
      guestId: 'guest_2',
      submissionId: 'sub_2',
      isBlank: true,
      artifactRef: null,
      submittedAt: '2026-12-17T02:00:00.000Z',
    },
  ],
};

function makeEvalStatus(
  overrides: Partial<RoundEvaluationStatusPayload> = {},
): RoundEvaluationStatusPayload {
  return {
    roomId: 'room_1',
    matchId: 'match_1',
    roundId: 'round_1',
    overallStatus: 'PROCESSING',
    providerAvailable: true,
    providerRetryAfterAt: null,
    providerMessage: null,
    updatedAt: '2026-12-17T02:00:01.000Z',
    submissions: [
      {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        status: 'PROCESSING',
        manualRetryAvailable: false,
        manualRetryUsed: false,
        retryExhausted: false,
        nextAutomaticRetryAt: null,
        failureReason: null,
        message: 'The Art Master is judging this drawing…',
      },
      {
        submissionId: 'sub_2',
        guestId: 'guest_2',
        status: 'SUCCEEDED',
        manualRetryAvailable: false,
        manualRetryUsed: false,
        retryExhausted: false,
        nextAutomaticRetryAt: null,
        failureReason: null,
        message: 'Judging complete.',
      },
    ],
    ...overrides,
  };
}

describe('M5.7 EvaluationStatusCoordinator & RoundRevealPanel failure/retry UI', () => {
  it('renders pending judging state with both drawings visible', () => {
    const html = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: {
          status: 'ready',
          reveal: REVEAL_PAYLOAD,
          artifactsBySubmissionId: {},
          error: null,
        },
        players: PLAYERS,
        currentGuestId: 'guest_1',
        evaluationStatus: makeEvalStatus({ overallStatus: 'PROCESSING' }),
      }),
    );

    expect(html).toContain('The Art Master is judging');
    expect(html).toContain('reveal-card-self');
    expect(html).toContain('reveal-card-opponent');
    expect(html).not.toContain('retry-evaluation-btn');
  });

  it('renders temporary failure, retry-available button for owner only, and loading state', () => {
    const failedStatus = makeEvalStatus({
      overallStatus: 'PARTIAL_FAILURE',
      submissions: [
        {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          status: 'FAILED',
          manualRetryAvailable: true,
          manualRetryUsed: false,
          retryExhausted: false,
          nextAutomaticRetryAt: null,
          failureReason: 'TEMPORARY_UNAVAILABLE',
          message:
            'AI judging is temporarily unavailable. You can retry judging this drawing.',
        },
        {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          status: 'SUCCEEDED',
          manualRetryAvailable: false,
          manualRetryUsed: false,
          retryExhausted: false,
          nextAutomaticRetryAt: null,
          failureReason: null,
          message: 'Judging complete.',
        },
      ],
    });

    const ownerHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: {
          status: 'ready',
          reveal: REVEAL_PAYLOAD,
          artifactsBySubmissionId: {},
          error: null,
        },
        players: PLAYERS,
        currentGuestId: 'guest_1',
        evaluationStatus: failedStatus,
        onRetrySubmission: vi.fn(),
      }),
    );
    expect(ownerHtml).toContain('Judging Needs Retry');
    expect(ownerHtml).toContain('evaluation-failure-banner');
    expect(ownerHtml).toContain('Retry Judging');
    expect(ownerHtml).toContain('retry-evaluation-btn');

    // Opponent does not get Retry Judging button for guest_1's failed submission
    const opponentHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: {
          status: 'ready',
          reveal: REVEAL_PAYLOAD,
          artifactsBySubmissionId: {},
          error: null,
        },
        players: PLAYERS,
        currentGuestId: 'guest_2',
        evaluationStatus: failedStatus,
        onRetrySubmission: vi.fn(),
      }),
    );
    expect(opponentHtml).not.toContain('retry-evaluation-btn');

    // Loading state disables button and shows Retrying…
    const retryingHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: {
          status: 'ready',
          reveal: REVEAL_PAYLOAD,
          artifactsBySubmissionId: {},
          error: null,
        },
        players: PLAYERS,
        currentGuestId: 'guest_1',
        evaluationStatus: failedStatus,
        onRetrySubmission: vi.fn(),
        isRetryingSubmissionId: 'sub_1',
      }),
    );
    expect(retryingHtml).toContain('Retrying Judging…');
    expect(retryingHtml).toContain('disabled=""');
  });

  it('hides retry button when quota/provider unavailable or retries exhausted, and shows scores on completion without rubric breakdown', () => {
    const quotaHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: {
          status: 'ready',
          reveal: REVEAL_PAYLOAD,
          artifactsBySubmissionId: {},
          error: null,
        },
        players: PLAYERS,
        currentGuestId: 'guest_1',
        evaluationStatus: makeEvalStatus({
          overallStatus: 'FAILED',
          providerAvailable: false,
          providerRetryAfterAt: null,
          providerMessage:
            'AI judging quota has been reached. Your drawings are safely saved—please try again later.',
          submissions: [
            {
              submissionId: 'sub_1',
              guestId: 'guest_1',
              status: 'FAILED',
              manualRetryAvailable: false,
              manualRetryUsed: false,
              retryExhausted: false,
              nextAutomaticRetryAt: null,
              failureReason: 'QUOTA_EXHAUSTED',
              message: 'AI judging quota has been reached.',
            },
            {
              submissionId: 'sub_2',
              guestId: 'guest_2',
              status: 'SUCCEEDED',
              manualRetryAvailable: false,
              manualRetryUsed: false,
              retryExhausted: false,
              nextAutomaticRetryAt: null,
              failureReason: null,
              message: 'Judging complete.',
            },
          ],
        }),
        onRetrySubmission: vi.fn(),
      }),
    );

    expect(quotaHtml).toContain('Judging Paused');
    expect(quotaHtml).toContain(
      'AI judging quota has been reached. Your drawings are safely saved—please try again later.',
    );
    expect(quotaHtml).not.toContain(
      'Your drawings are safely saved—please try again shortly.',
    );
    expect(quotaHtml).not.toContain('availability is being checked');
    expect(quotaHtml).not.toContain('retry-evaluation-btn');

    const fallbackHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: {
          status: 'ready',
          reveal: REVEAL_PAYLOAD,
          artifactsBySubmissionId: {},
          error: null,
        },
        players: PLAYERS,
        currentGuestId: 'guest_1',
        evaluationStatus: makeEvalStatus({
          overallStatus: 'FAILED',
          providerAvailable: false,
          providerRetryAfterAt: null,
          providerMessage: null,
          submissions: [
            {
              submissionId: 'sub_1',
              guestId: 'guest_1',
              status: 'FAILED',
              manualRetryAvailable: false,
              manualRetryUsed: false,
              retryExhausted: false,
              nextAutomaticRetryAt: null,
              failureReason: 'PROVIDER_UNAVAILABLE',
              message: null,
            },
            {
              submissionId: 'sub_2',
              guestId: 'guest_2',
              status: 'SUCCEEDED',
              manualRetryAvailable: false,
              manualRetryUsed: false,
              retryExhausted: false,
              nextAutomaticRetryAt: null,
              failureReason: null,
              message: 'Judging complete.',
            },
          ],
        }),
        onRetrySubmission: vi.fn(),
      }),
    );

    expect(fallbackHtml).toContain('Judging Paused');
    expect(
      fallbackHtml.split(
        'AI judging is temporarily unavailable. Your drawings are safely saved—please try again shortly.',
      ).length - 1,
    ).toBe(1);

    const roundResult: RoundResultPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      roundNumber: 1,
      isSuddenDeath: false,
      targetWord: 'lighthouse',
      nextMatchStatus: 'ROUND_RESULT',
      results: [
        {
          guestId: 'guest_1',
          roundScore: 84,
          cumulativeScore: 84,
          isBlank: true,
        },
        {
          guestId: 'guest_2',
          roundScore: 70,
          cumulativeScore: 70,
          isBlank: true,
        },
      ],
    };

    const resultHtml = renderToStaticMarkup(
      createElement(RoundRevealPanel, {
        state: {
          status: 'ready',
          reveal: REVEAL_PAYLOAD,
          artifactsBySubmissionId: {},
          error: null,
        },
        players: PLAYERS,
        currentGuestId: 'guest_1',
        roundResult,
      }),
    );

    expect(resultHtml).toContain('Round Complete');
    expect(resultHtml).toContain('Round: 84 / 100');
    expect(resultHtml).not.toContain('recognizabilityScore');
  });

  it('restores evaluationStatus on reconnect via MatchRecoveryCoordinator and ignores stale round events', async () => {
    const evalCoord = new EvaluationStatusCoordinator();
    const revealCoord = new RoundRevealCoordinator({
      fetchRevealedRound: vi.fn(async () => REVEAL_PAYLOAD),
      fetchRevealedArtifact: vi.fn(),
    });
    const recoveryCoord = new MatchRecoveryCoordinator({
      fetchMatchRecovery: vi.fn(async () => ({
        room: {
          id: 'room_1',
          code: 'ABC234',
          hostId: 'guest_1',
          status: 'EVALUATING',
          joinOpen: false,
          difficulty: 'medium',
          rounds: 3,
          roundDurationSeconds: 60,
          players: [...PLAYERS],
        },
        match: {
          matchId: 'match_1',
          status: 'EVALUATING',
          currentRoundNumber: 1,
          totalRegularRounds: 3,
          playerOneGuestId: 'guest_1',
          playerTwoGuestId: 'guest_2',
          playerOneScore: 0,
          playerTwoScore: 0,
          winnerGuestId: null,
          completedAt: null,
        },
        countdown: null,
        activeRound: null,
        reveal: REVEAL_PAYLOAD,
        evaluationStatus: makeEvalStatus({ overallStatus: 'PARTIAL_FAILURE' }),
        roundResult: null,
        matchResult: null,
      })),
    });

    recoveryCoord.setScope('room_1', 'guest_1');
    await recoveryCoord.recover({
      reveal: revealCoord,
      evaluationStatus: evalCoord,
    });

    expect(evalCoord.getStatus()?.overallStatus).toBe('PARTIAL_FAILURE');

    // Stale round event must be ignored
    evalCoord.handleStatusEvent(
      makeEvalStatus({ roundId: 'round_other', overallStatus: 'FAILED' }),
    );
    expect(evalCoord.getStatus()?.roundId).toBe('round_1');
    expect(evalCoord.getStatus()?.overallStatus).toBe('PARTIAL_FAILURE');
    expect(SOCKET_EVENTS.EVALUATION_STATUS).toBe('evaluation:status');
  });
});
