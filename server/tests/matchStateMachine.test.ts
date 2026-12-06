import type { MatchStatus } from '@draw-battle/shared';
import { describe, expect, it } from 'vitest';
import { AppError } from '../dist/middleware/errorHandler.js';
import {
  activateRound,
  advanceAfterRoundResult,
  applyRoundResult,
  cancelCountdown,
  createInitialMatchState,
  failEvaluation,
  forfeitMatch,
  interruptMatch,
  recordSubmission,
  retryEvaluation,
  startCountdown,
  type MatchMachineState,
} from '../dist/modules/match/matchStateMachine.js';

function makeReadyLobby(totalRegularRounds: 3 | 5 = 3): MatchMachineState {
  return createInitialMatchState({
    matchId: 'match_1',
    roomId: 'room_1',
    totalRegularRounds,
    playerOneGuestId: 'guest_1',
    playerTwoGuestId: 'guest_2',
    playerOneReady: true,
    playerTwoReady: true,
  });
}

function playSingleRound(
  state: MatchMachineState,
  params: {
    roundId: string;
    targetWord: string;
    isSuddenDeath: boolean;
    p1Score: number;
    p2Score: number;
  },
): MatchMachineState {
  const active = activateRound(state, {
    roundId: params.roundId,
    targetWord: params.targetWord,
    isSuddenDeath: params.isSuddenDeath,
  });
  const afterP1 = recordSubmission(active, { guestId: 'guest_1' });
  expect(afterP1.status).toBe(
    params.isSuddenDeath ? 'SUDDEN_DEATH' : 'ROUND_ACTIVE',
  );
  const evaluating = recordSubmission(afterP1, { guestId: 'guest_2' });
  expect(evaluating.status).toBe('EVALUATING');
  expect(evaluating.activeRound?.status).toBe('ENDED');

  const resultState = applyRoundResult(evaluating, {
    playerOneRoundScore: params.p1Score,
    playerTwoRoundScore: params.p2Score,
  });
  expect(resultState.status).toBe('ROUND_RESULT');
  expect(resultState.activeRound?.resultApplied).toBe(true);
  return advanceAfterRoundResult(resultState);
}

describe('M4.1 MatchStateMachine', () => {
  it('validates initial match creation preconditions', () => {
    expect(() =>
      createInitialMatchState({
        matchId: 'm1',
        roomId: 'r1',
        totalRegularRounds: 3,
        playerOneGuestId: 'g1',
        playerTwoGuestId: 'g1',
      }),
    ).toThrow(AppError);

    expect(() =>
      createInitialMatchState({
        matchId: 'm1',
        roomId: 'r1',
        totalRegularRounds: 4 as 3,
        playerOneGuestId: 'g1',
        playerTwoGuestId: 'g2',
      }),
    ).toThrow(AppError);
  });

  it('requires both players Ready and host role to start countdown, and resets readiness on cancel', () => {
    const notReady = createInitialMatchState({
      matchId: 'm1',
      roomId: 'r1',
      totalRegularRounds: 3,
      playerOneGuestId: 'guest_1',
      playerTwoGuestId: 'guest_2',
      playerOneReady: true,
      playerTwoReady: false,
    });
    const beforeSnapshot = structuredClone(notReady);

    expect(() =>
      startCountdown(notReady, {
        requesterGuestId: 'guest_1',
        hostGuestId: 'guest_1',
      }),
    ).toThrow(/Ready/i);
    expect(notReady).toEqual(beforeSnapshot);

    const readyLobby = makeReadyLobby();
    expect(() =>
      startCountdown(readyLobby, {
        requesterGuestId: 'guest_2',
        hostGuestId: 'guest_1',
      }),
    ).toThrow(/host/i);

    const countdown = startCountdown(readyLobby, {
      requesterGuestId: 'guest_1',
      hostGuestId: 'guest_1',
    });
    expect(countdown.status).toBe('COUNTDOWN');

    const cancelled = cancelCountdown(countdown);
    expect(cancelled.status).toBe('LOBBY');
    expect(cancelled.playerOneReady).toBe(false);
    expect(cancelled.playerTwoReady).toBe(false);
  });

  it('progresses through a 3-round regular match and completes with cumulative winner', () => {
    let state = startCountdown(makeReadyLobby(3), {
      requesterGuestId: 'guest_1',
      hostGuestId: 'guest_1',
    });

    state = playSingleRound(state, {
      roundId: 'r1',
      targetWord: 'apple',
      isSuddenDeath: false,
      p1Score: 70,
      p2Score: 60,
    });
    expect(state.status).toBe('COUNTDOWN');
    expect(state.currentRoundNumber).toBe(1);

    state = playSingleRound(state, {
      roundId: 'r2',
      targetWord: 'bridge',
      isSuddenDeath: false,
      p1Score: 80,
      p2Score: 85,
    });
    expect(state.status).toBe('COUNTDOWN');
    expect(state.currentRoundNumber).toBe(2);

    state = playSingleRound(state, {
      roundId: 'r3',
      targetWord: 'castle',
      isSuddenDeath: false,
      p1Score: 90,
      p2Score: 75,
    });
    expect(state.status).toBe('MATCH_COMPLETED');
    expect(state.playerOneScore).toBe(240);
    expect(state.playerTwoScore).toBe(220);
    expect(state.winnerGuestId).toBe('guest_1');
  });

  it('enters Sudden Death on final-round tie, continues on Sudden Death tie, and completes on decisive Sudden Death round', () => {
    let state = startCountdown(makeReadyLobby(3), {
      requesterGuestId: 'guest_1',
      hostGuestId: 'guest_1',
    });

    for (let i = 1; i <= 3; i++) {
      state = playSingleRound(state, {
        roundId: `r${i}`,
        targetWord: `word_${i}`,
        isSuddenDeath: false,
        p1Score: 50,
        p2Score: 50,
      });
    }
    expect(state.status).toBe('SUDDEN_DEATH');
    expect(state.winnerGuestId).toBeNull();

    // Sudden Death round 4 also ties -> remains SUDDEN_DEATH
    state = startCountdown(state, {
      requesterGuestId: 'guest_1',
      hostGuestId: 'guest_1',
    });
    state = playSingleRound(state, {
      roundId: 'r4',
      targetWord: 'sd_tie',
      isSuddenDeath: true,
      p1Score: 80,
      p2Score: 80,
    });
    expect(state.status).toBe('SUDDEN_DEATH');
    expect(state.currentRoundNumber).toBe(4);

    // Sudden Death round 5 is decisive -> MATCH_COMPLETED
    state = startCountdown(state, {
      requesterGuestId: 'guest_1',
      hostGuestId: 'guest_1',
    });
    state = playSingleRound(state, {
      roundId: 'r5',
      targetWord: 'sd_win',
      isSuddenDeath: true,
      p1Score: 65,
      p2Score: 90,
    });
    expect(state.status).toBe('MATCH_COMPLETED');
    expect(state.winnerGuestId).toBe('guest_2');
    expect(state.playerOneScore).toBe(295);
    expect(state.playerTwoScore).toBe(320);
  });

  it('preserves EVALUATING state on evaluation failure, supports retry, and prevents duplicate result application', () => {
    const countdown = startCountdown(makeReadyLobby(3), {
      requesterGuestId: 'guest_1',
      hostGuestId: 'guest_1',
    });
    const active = activateRound(countdown, {
      roundId: 'r1',
      targetWord: 'rocket',
      isSuddenDeath: false,
    });
    const afterP1 = recordSubmission(active, { guestId: 'guest_1' });

    // Cannot apply result before both submissions are secured
    expect(() =>
      applyRoundResult(afterP1, {
        playerOneRoundScore: 50,
        playerTwoRoundScore: 50,
      }),
    ).toThrow(AppError);

    // Duplicate submission by same player rejected without mutating state
    const afterP1Snapshot = structuredClone(afterP1);
    expect(() => recordSubmission(afterP1, { guestId: 'guest_1' })).toThrow(
      /already submitted/i,
    );
    expect(afterP1).toEqual(afterP1Snapshot);

    const evaluating = recordSubmission(afterP1, { guestId: 'guest_2' });
    const failed = failEvaluation(evaluating);
    expect(failed.status).toBe('EVALUATING');
    expect(failed.activeRound?.evaluationStatus).toBe('FAILED');
    expect(failed.activeRound?.resultApplied).toBe(false);

    const retried = retryEvaluation(failed);
    expect(retried.status).toBe('EVALUATING');
    expect(retried.activeRound?.evaluationStatus).toBe('PROCESSING');

    const resultState = applyRoundResult(retried, {
      playerOneRoundScore: 88,
      playerTwoRoundScore: 72,
    });
    expect(resultState.status).toBe('ROUND_RESULT');

    // Duplicate result application rejected without mutating scores
    const resultSnapshot = structuredClone(resultState);
    expect(() =>
      applyRoundResult(resultState, {
        playerOneRoundScore: 10,
        playerTwoRoundScore: 10,
      }),
    ).toThrow(AppError);
    expect(resultState).toEqual(resultSnapshot);
  });

  it('distinguishes disconnect forfeit (MATCH_COMPLETED with winner) from INTERRUPTED (system failure, no winner), including during initial COUNTDOWN', () => {
    const countdown = startCountdown(makeReadyLobby(3), {
      requesterGuestId: 'guest_1',
      hostGuestId: 'guest_1',
    });
    expect(countdown.currentRoundNumber).toBe(0);

    // Disconnection forfeit during initial COUNTDOWN (before round 1 activates)
    const countdownForfeited = forfeitMatch(countdown, {
      disconnectedGuestId: 'guest_1',
    });
    expect(countdownForfeited.status).toBe('MATCH_COMPLETED');
    expect(countdownForfeited.winnerGuestId).toBe('guest_2');
    expect(countdownForfeited.forfeitedByGuestId).toBe('guest_1');

    const active = activateRound(countdown, {
      roundId: 'r1',
      targetWord: 'guitar',
      isSuddenDeath: false,
    });

    const forfeited = forfeitMatch(active, { disconnectedGuestId: 'guest_2' });
    expect(forfeited.status).toBe('MATCH_COMPLETED');
    expect(forfeited.winnerGuestId).toBe('guest_1');
    expect(forfeited.forfeitedByGuestId).toBe('guest_2');

    const interrupted = interruptMatch(active, {
      reason: 'Database connection lost during round.',
    });
    expect(interrupted.status).toBe('INTERRUPTED');
    expect(interrupted.winnerGuestId).toBeNull();
    expect(interrupted.interruptedReason).toBe(
      'Database connection lost during round.',
    );

    // Terminal states reject any further transitions (including forfeitMatch) without mutation
    const forfeitedSnapshot = structuredClone(forfeited);
    expect(() => recordSubmission(forfeited, { guestId: 'guest_1' })).toThrow(
      AppError,
    );
    expect(() =>
      forfeitMatch(forfeited, { disconnectedGuestId: 'guest_1' }),
    ).toThrow(AppError);
    expect(() => interruptMatch(forfeited, { reason: 'Late error' })).toThrow(
      AppError,
    );
    expect(forfeited).toEqual(forfeitedSnapshot);
  });

  it('rejects invalid transitions across all statuses without mutating input state', () => {
    const lobby = makeReadyLobby(3);
    const countdown = startCountdown(lobby, {
      requesterGuestId: 'guest_1',
      hostGuestId: 'guest_1',
    });
    const roundActive = activateRound(countdown, {
      roundId: 'r1',
      targetWord: 'sun',
      isSuddenDeath: false,
    });
    const afterP1 = recordSubmission(roundActive, { guestId: 'guest_1' });
    const evaluating = recordSubmission(afterP1, { guestId: 'guest_2' });
    const roundResult = applyRoundResult(evaluating, {
      playerOneRoundScore: 40,
      playerTwoRoundScore: 50,
    });
    const completed = forfeitMatch(roundActive, {
      disconnectedGuestId: 'guest_2',
    });
    const interrupted = interruptMatch(roundActive, {
      reason: 'System error',
    });

    const invalidCases: Array<{
      name: string;
      state: MatchMachineState;
      run: (s: MatchMachineState) => MatchMachineState;
    }> = [
      {
        name: 'activateRound from LOBBY',
        state: lobby,
        run: (s) =>
          activateRound(s, {
            roundId: 'r1',
            targetWord: 'sun',
            isSuddenDeath: false,
          }),
      },
      {
        name: 'cancelCountdown from ROUND_ACTIVE',
        state: roundActive,
        run: (s) => cancelCountdown(s),
      },
      {
        name: 'cancelCountdown from mid-match COUNTDOWN (round > 0)',
        state: advanceAfterRoundResult(roundResult),
        run: (s) => cancelCountdown(s),
      },
      {
        name: 'startCountdown from ROUND_ACTIVE',
        state: roundActive,
        run: (s) =>
          startCountdown(s, {
            requesterGuestId: 'guest_1',
            hostGuestId: 'guest_1',
          }),
      },
      {
        name: 'recordSubmission from EVALUATING',
        state: evaluating,
        run: (s) => recordSubmission(s, { guestId: 'guest_1' }),
      },
      {
        name: 'failEvaluation from ROUND_ACTIVE',
        state: roundActive,
        run: (s) => failEvaluation(s),
      },
      {
        name: 'advanceAfterRoundResult from EVALUATING',
        state: evaluating,
        run: (s) => advanceAfterRoundResult(s),
      },
      {
        name: 'forfeitMatch from LOBBY',
        state: lobby,
        run: (s) => forfeitMatch(s, { disconnectedGuestId: 'guest_1' }),
      },
      {
        name: 'interruptMatch from LOBBY',
        state: lobby,
        run: (s) => interruptMatch(s, { reason: 'test' }),
      },
      {
        name: 'startCountdown from MATCH_COMPLETED',
        state: completed,
        run: (s) =>
          startCountdown(s, {
            requesterGuestId: 'guest_1',
            hostGuestId: 'guest_1',
          }),
      },
      {
        name: 'forfeitMatch from INTERRUPTED',
        state: interrupted,
        run: (s) => forfeitMatch(s, { disconnectedGuestId: 'guest_1' }),
      },
    ];

    for (const tc of invalidCases) {
      const snapshot = structuredClone(tc.state);
      expect(() => tc.run(tc.state), tc.name).toThrow(AppError);
      expect(tc.state, `${tc.name} mutated input`).toEqual(snapshot);
    }

    // Sanity check: all 8 MatchStatus values are represented in the test suite
    const coveredStatuses: MatchStatus[] = [
      lobby.status,
      countdown.status,
      roundActive.status,
      evaluating.status,
      roundResult.status,
      'SUDDEN_DEATH',
      completed.status,
      interrupted.status,
    ];
    expect(new Set(coveredStatuses).size).toBe(8);
  });
});
