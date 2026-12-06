import {
  MAX_ROUND_SCORE,
  ROUND_COUNTS,
  type MatchStatus,
} from '@draw-battle/shared';
import type {
  EvaluationStatus,
  RoundStatus,
} from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';

export interface RoundMachineState {
  readonly roundId: string;
  readonly roundNumber: number;
  readonly isSuddenDeath: boolean;
  readonly targetWord: string;
  readonly status: RoundStatus;
  readonly playerOneSubmitted: boolean;
  readonly playerTwoSubmitted: boolean;
  readonly evaluationStatus: EvaluationStatus;
  readonly resultApplied: boolean;
}

export interface MatchMachineState {
  readonly matchId: string;
  readonly roomId: string;
  readonly status: MatchStatus;
  readonly totalRegularRounds: (typeof ROUND_COUNTS)[number];
  readonly currentRoundNumber: number;
  readonly playerOneGuestId: string;
  readonly playerTwoGuestId: string;
  readonly playerOneReady: boolean;
  readonly playerTwoReady: boolean;
  readonly playerOneScore: number;
  readonly playerTwoScore: number;
  readonly winnerGuestId: string | null;
  readonly forfeitedByGuestId: string | null;
  readonly interruptedReason: string | null;
  readonly activeRound: RoundMachineState | null;
}

export interface CreateMatchStateParams {
  readonly matchId: string;
  readonly roomId: string;
  readonly totalRegularRounds: (typeof ROUND_COUNTS)[number];
  readonly playerOneGuestId: string;
  readonly playerTwoGuestId: string;
  readonly playerOneReady?: boolean;
  readonly playerTwoReady?: boolean;
}

const TERMINAL_MATCH_STATUSES: ReadonlySet<MatchStatus> = new Set([
  'MATCH_COMPLETED',
  'INTERRUPTED',
]);

function assertNonEmpty(value: string, label: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} is required.`);
  }
}

function assertParticipant(state: MatchMachineState, guestId: string): void {
  assertNonEmpty(guestId, 'guestId');
  if (
    guestId !== state.playerOneGuestId &&
    guestId !== state.playerTwoGuestId
  ) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only match participants may perform this action.',
    );
  }
}

function assertNotTerminal(state: MatchMachineState, action: string): void {
  if (TERMINAL_MATCH_STATUSES.has(state.status)) {
    throw new AppError(
      409,
      'CONFLICT',
      `Cannot ${action} when match is in terminal state ${state.status}.`,
    );
  }
}

function cloneState(
  state: MatchMachineState,
  patch: Partial<MatchMachineState>,
): MatchMachineState {
  return {
    ...state,
    activeRound: state.activeRound ? { ...state.activeRound } : null,
    ...patch,
  };
}

/**
 * Creates the initial match state in `LOBBY` before countdown or rounds begin.
 */
export function createInitialMatchState(
  params: CreateMatchStateParams,
): MatchMachineState {
  assertNonEmpty(params.matchId, 'matchId');
  assertNonEmpty(params.roomId, 'roomId');
  assertNonEmpty(params.playerOneGuestId, 'playerOneGuestId');
  assertNonEmpty(params.playerTwoGuestId, 'playerTwoGuestId');

  if (params.playerOneGuestId === params.playerTwoGuestId) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'A match requires two distinct players.',
    );
  }
  if (!ROUND_COUNTS.includes(params.totalRegularRounds)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Invalid totalRegularRounds (${params.totalRegularRounds}).`,
    );
  }

  return {
    matchId: params.matchId,
    roomId: params.roomId,
    status: 'LOBBY',
    totalRegularRounds: params.totalRegularRounds,
    currentRoundNumber: 0,
    playerOneGuestId: params.playerOneGuestId,
    playerTwoGuestId: params.playerTwoGuestId,
    playerOneReady: params.playerOneReady ?? false,
    playerTwoReady: params.playerTwoReady ?? false,
    playerOneScore: 0,
    playerTwoScore: 0,
    winnerGuestId: null,
    forfeitedByGuestId: null,
    interruptedReason: null,
    activeRound: null,
  };
}

/**
 * Transitions from `LOBBY` (host-initiated, both ready) or `SUDDEN_DEATH` into
 * the synchronized 5-second `COUNTDOWN`.
 */
export function startCountdown(
  state: MatchMachineState,
  params: { readonly requesterGuestId: string; readonly hostGuestId: string },
): MatchMachineState {
  assertNotTerminal(state, 'start countdown');
  assertNonEmpty(params.requesterGuestId, 'requesterGuestId');
  assertNonEmpty(params.hostGuestId, 'hostGuestId');

  if (state.status === 'LOBBY') {
    if (params.requesterGuestId !== params.hostGuestId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only the room host can start the match.',
      );
    }
    if (!state.playerOneReady || !state.playerTwoReady) {
      throw new AppError(
        409,
        'CONFLICT',
        'Both players must be Ready before starting countdown.',
      );
    }
    return cloneState(state, { status: 'COUNTDOWN' });
  }

  if (state.status === 'SUDDEN_DEATH') {
    if (state.activeRound && state.activeRound.status !== 'ENDED') {
      throw new AppError(
        409,
        'CONFLICT',
        'Cannot start Sudden Death countdown while a round is still active.',
      );
    }
    return cloneState(state, { status: 'COUNTDOWN' });
  }

  throw new AppError(
    409,
    'CONFLICT',
    `Cannot start countdown from ${state.status}.`,
  );
}

/**
 * Cancels an initial pre-match countdown and resets both players to Not Ready.
 */
export function cancelCountdown(state: MatchMachineState): MatchMachineState {
  if (state.status !== 'COUNTDOWN' || state.currentRoundNumber > 0) {
    throw new AppError(
      409,
      'CONFLICT',
      `Cannot cancel pre-match countdown from ${state.status} (round ${state.currentRoundNumber}).`,
    );
  }
  return cloneState(state, {
    status: 'LOBBY',
    playerOneReady: false,
    playerTwoReady: false,
    activeRound: null,
  });
}

/**
 * Activates the next regular or Sudden Death round once `COUNTDOWN` finishes.
 */
export function activateRound(
  state: MatchMachineState,
  params: {
    readonly roundId: string;
    readonly targetWord: string;
    readonly isSuddenDeath: boolean;
  },
): MatchMachineState {
  if (state.status !== 'COUNTDOWN') {
    throw new AppError(
      409,
      'CONFLICT',
      `Cannot activate round from ${state.status}.`,
    );
  }
  assertNonEmpty(params.roundId, 'roundId');
  assertNonEmpty(params.targetWord, 'targetWord');

  const nextRoundNumber = state.currentRoundNumber + 1;
  const expectsSuddenDeath = nextRoundNumber > state.totalRegularRounds;
  if (params.isSuddenDeath !== expectsSuddenDeath) {
    throw new AppError(
      409,
      'CONFLICT',
      `Round ${nextRoundNumber} sudden-death flag (${params.isSuddenDeath}) does not match expected (${expectsSuddenDeath}).`,
    );
  }

  const nextRound: RoundMachineState = {
    roundId: params.roundId,
    roundNumber: nextRoundNumber,
    isSuddenDeath: params.isSuddenDeath,
    targetWord: params.targetWord.trim(),
    status: 'ACTIVE',
    playerOneSubmitted: false,
    playerTwoSubmitted: false,
    evaluationStatus: 'PENDING',
    resultApplied: false,
  };

  return cloneState(state, {
    status: params.isSuddenDeath ? 'SUDDEN_DEATH' : 'ROUND_ACTIVE',
    currentRoundNumber: nextRoundNumber,
    activeRound: nextRound,
  });
}

/**
 * Records a player's submission for the active round. When both submissions are
 * secured, ends the round and transitions to `EVALUATING`.
 */
export function recordSubmission(
  state: MatchMachineState,
  params: { readonly guestId: string },
): MatchMachineState {
  if (state.status !== 'ROUND_ACTIVE' && state.status !== 'SUDDEN_DEATH') {
    throw new AppError(
      409,
      'CONFLICT',
      `Cannot submit drawing from match state ${state.status}.`,
    );
  }
  if (!state.activeRound || state.activeRound.status !== 'ACTIVE') {
    throw new AppError(
      409,
      'CONFLICT',
      'Cannot submit drawing when there is no active round.',
    );
  }
  assertParticipant(state, params.guestId);

  const isPlayerOne = params.guestId === state.playerOneGuestId;
  if (
    (isPlayerOne && state.activeRound.playerOneSubmitted) ||
    (!isPlayerOne && state.activeRound.playerTwoSubmitted)
  ) {
    throw new AppError(
      409,
      'CONFLICT',
      'Player has already submitted for this round.',
    );
  }

  const playerOneSubmitted = isPlayerOne
    ? true
    : state.activeRound.playerOneSubmitted;
  const playerTwoSubmitted = !isPlayerOne
    ? true
    : state.activeRound.playerTwoSubmitted;
  const bothSubmitted = playerOneSubmitted && playerTwoSubmitted;

  const nextRound: RoundMachineState = {
    ...state.activeRound,
    playerOneSubmitted,
    playerTwoSubmitted,
    status: bothSubmitted ? 'ENDED' : 'ACTIVE',
    evaluationStatus: bothSubmitted ? 'PROCESSING' : 'PENDING',
  };

  return cloneState(state, {
    status: bothSubmitted ? 'EVALUATING' : state.status,
    activeRound: nextRound,
  });
}

/**
 * Records an evaluation failure while preserving `EVALUATING` state and
 * preventing premature advancement to `ROUND_RESULT`.
 */
export function failEvaluation(state: MatchMachineState): MatchMachineState {
  if (
    state.status !== 'EVALUATING' ||
    !state.activeRound ||
    state.activeRound.resultApplied
  ) {
    throw new AppError(
      409,
      'CONFLICT',
      `Cannot mark evaluation failed from ${state.status}.`,
    );
  }
  return cloneState(state, {
    activeRound: {
      ...state.activeRound,
      evaluationStatus: 'FAILED',
    },
  });
}

/**
 * Transitions a failed evaluation back to `PROCESSING` for a retry.
 */
export function retryEvaluation(state: MatchMachineState): MatchMachineState {
  if (
    state.status !== 'EVALUATING' ||
    !state.activeRound ||
    state.activeRound.evaluationStatus !== 'FAILED' ||
    state.activeRound.resultApplied
  ) {
    throw new AppError(
      409,
      'CONFLICT',
      `Cannot retry evaluation from ${state.status}.`,
    );
  }
  return cloneState(state, {
    activeRound: {
      ...state.activeRound,
      evaluationStatus: 'PROCESSING',
    },
  });
}

/**
 * Applies official round scores exactly once after both submissions are secured
 * and transitions the match to `ROUND_RESULT`.
 */
export function applyRoundResult(
  state: MatchMachineState,
  params: {
    readonly playerOneRoundScore: number;
    readonly playerTwoRoundScore: number;
  },
): MatchMachineState {
  if (state.status !== 'EVALUATING' || !state.activeRound) {
    throw new AppError(
      409,
      'CONFLICT',
      `Cannot apply round result from ${state.status}.`,
    );
  }
  if (
    !state.activeRound.playerOneSubmitted ||
    !state.activeRound.playerTwoSubmitted
  ) {
    throw new AppError(
      409,
      'CONFLICT',
      'Cannot apply round result before both submissions are secured.',
    );
  }
  if (state.activeRound.resultApplied) {
    throw new AppError(
      409,
      'CONFLICT',
      'Round result has already been applied.',
    );
  }
  for (const [label, score] of [
    ['playerOneRoundScore', params.playerOneRoundScore],
    ['playerTwoRoundScore', params.playerTwoRoundScore],
  ] as const) {
    if (!Number.isInteger(score) || score < 0 || score > MAX_ROUND_SCORE) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `${label} must be an integer between 0 and ${MAX_ROUND_SCORE}.`,
      );
    }
  }

  return cloneState(state, {
    status: 'ROUND_RESULT',
    playerOneScore: state.playerOneScore + params.playerOneRoundScore,
    playerTwoScore: state.playerTwoScore + params.playerTwoRoundScore,
    activeRound: {
      ...state.activeRound,
      status: 'ENDED',
      evaluationStatus: 'SUCCEEDED',
      resultApplied: true,
    },
  });
}

/**
 * Advances from `ROUND_RESULT` to the next `COUNTDOWN` (more regular rounds),
 * `SUDDEN_DEATH` (tied after final regular or tied Sudden Death round), or
 * `MATCH_COMPLETED` (decisive winner).
 */
export function advanceAfterRoundResult(
  state: MatchMachineState,
): MatchMachineState {
  if (
    state.status !== 'ROUND_RESULT' ||
    !state.activeRound ||
    !state.activeRound.resultApplied
  ) {
    throw new AppError(
      409,
      'CONFLICT',
      `Cannot advance after round result from ${state.status}.`,
    );
  }

  if (
    !state.activeRound.isSuddenDeath &&
    state.currentRoundNumber < state.totalRegularRounds
  ) {
    return cloneState(state, { status: 'COUNTDOWN' });
  }

  if (state.playerOneScore === state.playerTwoScore) {
    return cloneState(state, { status: 'SUDDEN_DEATH' });
  }

  const winnerGuestId =
    state.playerOneScore > state.playerTwoScore
      ? state.playerOneGuestId
      : state.playerTwoGuestId;

  return cloneState(state, {
    status: 'MATCH_COMPLETED',
    winnerGuestId,
  });
}

/**
 * Ends an active match as `MATCH_COMPLETED` when a disconnected player fails
 * to reconnect within the 30-second grace period.
 */
export function forfeitMatch(
  state: MatchMachineState,
  params: { readonly disconnectedGuestId: string },
): MatchMachineState {
  assertNotTerminal(state, 'forfeit match');
  if (state.status === 'LOBBY') {
    throw new AppError(
      409,
      'CONFLICT',
      'Cannot forfeit match while still in LOBBY.',
    );
  }
  assertParticipant(state, params.disconnectedGuestId);

  const winnerGuestId =
    params.disconnectedGuestId === state.playerOneGuestId
      ? state.playerTwoGuestId
      : state.playerOneGuestId;

  return cloneState(state, {
    status: 'MATCH_COMPLETED',
    winnerGuestId,
    forfeitedByGuestId: params.disconnectedGuestId,
  });
}

/**
 * Marks a non-terminal match as `INTERRUPTED` due to an unrecoverable system
 * failure without declaring a winner.
 */
export function interruptMatch(
  state: MatchMachineState,
  params: { readonly reason: string },
): MatchMachineState {
  assertNotTerminal(state, 'interrupt match');
  if (state.status === 'LOBBY') {
    throw new AppError(
      409,
      'CONFLICT',
      'Cannot interrupt a match that is still in LOBBY.',
    );
  }
  assertNonEmpty(params.reason, 'reason');

  return cloneState(state, {
    status: 'INTERRUPTED',
    winnerGuestId: null,
    interruptedReason: params.reason.trim(),
  });
}
