import type { Difficulty, DrawingOperation } from '@draw-battle/shared';

export const DEMO_DEFAULT_ROUND_DURATION_SECONDS = 60;
import {
  evaluateDemoDrawing,
  type DemoEvaluationResult,
} from './demoEvaluator';
import { generateSimulatedOpponentDrawing } from './demoOpponent';
import { selectDemoWord } from './demoWords';

export type DemoStage = 'disclosure' | 'drawing' | 'results';

export interface DemoRoundSession {
  readonly roundId: string;
  readonly difficulty: Difficulty;
  readonly targetWord: string;
  readonly durationSeconds: number;
  readonly startedAtMs: number;
  readonly endsAtMs: number;
  readonly stage: DemoStage;
  readonly playerOperations: ReadonlyArray<DrawingOperation>;
  readonly playerIsBlank: boolean;
  readonly opponentOperations: ReadonlyArray<DrawingOperation> | null;
  readonly playerEvaluation: DemoEvaluationResult | null;
  readonly opponentEvaluation: DemoEvaluationResult | null;
}

export function createDemoRoundSession(params: {
  readonly difficulty: Difficulty;
  readonly previousWord?: string | null;
  readonly nowMs?: number;
  readonly durationSeconds?: number;
  readonly random?: () => number;
}): DemoRoundSession {
  const nowMs = params.nowMs ?? Date.now();
  const durationSeconds =
    params.durationSeconds ?? DEMO_DEFAULT_ROUND_DURATION_SECONDS;
  const roundId = `demo_${nowMs}`;
  const targetWord = selectDemoWord(
    params.difficulty,
    params.previousWord,
    params.random,
  );

  return {
    roundId,
    difficulty: params.difficulty,
    targetWord,
    durationSeconds,
    startedAtMs: nowMs,
    endsAtMs: nowMs + durationSeconds * 1000,
    stage: 'drawing',
    playerOperations: [],
    playerIsBlank: true,
    opponentOperations: null,
    playerEvaluation: null,
    opponentEvaluation: null,
  };
}

export function completeDemoRoundSession(
  session: DemoRoundSession,
  playerSubmission: {
    readonly operations: ReadonlyArray<DrawingOperation>;
    readonly isBlank: boolean;
  },
): DemoRoundSession {
  if (session.stage === 'results') {
    return session;
  }

  const opponentOperations = generateSimulatedOpponentDrawing(
    session.targetWord,
    session.difficulty,
  );

  const playerEvaluation = evaluateDemoDrawing({
    word: session.targetWord,
    difficulty: session.difficulty,
    operations: playerSubmission.operations,
    isBlank: playerSubmission.isBlank,
    isSimulatedOpponent: false,
  });

  const opponentEvaluation = evaluateDemoDrawing({
    word: session.targetWord,
    difficulty: session.difficulty,
    operations: opponentOperations,
    isBlank: false,
    isSimulatedOpponent: true,
  });

  return {
    ...session,
    stage: 'results',
    playerOperations: [...playerSubmission.operations],
    playerIsBlank: playerSubmission.isBlank,
    opponentOperations,
    playerEvaluation,
    opponentEvaluation,
  };
}
