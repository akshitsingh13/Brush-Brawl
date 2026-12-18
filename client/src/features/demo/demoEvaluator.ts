import type { Difficulty, DrawingOperation } from '@draw-battle/shared';

export interface DemoScoreBreakdown {
  readonly recognizability: number;
  readonly keyVisualFeatures: number;
  readonly relevance: number;
  readonly completeness: number;
}

export interface DemoEvaluationInput {
  readonly word: string;
  readonly difficulty: Difficulty;
  readonly operations: ReadonlyArray<DrawingOperation>;
  readonly isBlank: boolean;
  readonly isSimulatedOpponent?: boolean;
}

export interface DemoEvaluationResult {
  readonly breakdown: DemoScoreBreakdown;
  readonly totalScore: number;
  readonly feedback: string;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Simulated, client-only rubric evaluator for Demo Mode.
 * Produces plausible 0-100 rubric scores (40/30/15/15) without calling any AI API.
 */
export function evaluateDemoDrawing(
  input: DemoEvaluationInput,
): DemoEvaluationResult {
  const nonClearOps = input.operations.filter((op) => op.type !== 'clear');
  if (input.isBlank || nonClearOps.length === 0) {
    return {
      breakdown: {
        recognizability: 0,
        keyVisualFeatures: 0,
        relevance: 0,
        completeness: 0,
      },
      totalScore: 0,
      feedback: 'Canvas was blank — simulated demo score is 0.',
    };
  }

  const distinctColors = new Set(nonClearOps.map((op) => op.color)).size;
  const hasShapes = nonClearOps.some((op) => op.type === 'shape');
  const strokeCount = nonClearOps.filter((op) => op.type === 'stroke').length;
  const opCount = nonClearOps.length;

  const difficultyTargetOps =
    input.difficulty === 'easy' ? 4 : input.difficulty === 'medium' ? 6 : 8;
  const richnessRatio = Math.min(1, opCount / difficultyTargetOps);

  const recognizability = clampInt(
    18 + richnessRatio * 17 + (distinctColors >= 2 ? 3 : 0),
    0,
    40,
  );
  const keyVisualFeatures = clampInt(
    12 + richnessRatio * 13 + (hasShapes ? 3 : 0) + (strokeCount >= 2 ? 2 : 0),
    0,
    30,
  );
  const relevance = clampInt(8 + richnessRatio * 6, 0, 15);
  const completeness = clampInt(
    6 + richnessRatio * 7 + (distinctColors >= 2 ? 2 : 0),
    0,
    15,
  );

  const totalScore =
    recognizability + keyVisualFeatures + relevance + completeness;

  const feedback = input.isSimulatedOpponent
    ? `Simulated opponent sketch for "${input.word}" (${input.difficulty}) — demo scores only.`
    : `Simulated demo feedback for "${input.word}": ${opCount} strokes/shapes with ${distinctColors} color${distinctColors === 1 ? '' : 's'}.`;

  return {
    breakdown: {
      recognizability,
      keyVisualFeatures,
      relevance,
      completeness,
    },
    totalScore,
    feedback,
  };
}
