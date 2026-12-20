import {
  MAX_PLAYERS_PER_ROOM,
  MAX_ROUND_SCORE,
  type Difficulty,
} from '@draw-battle/shared';
import { z } from 'zod';

/**
 * Fixed evaluation lease duration (65s) and safety buffer (45s above a single
 * 20s provider request timeout, leaving 25s of headroom even when primary and
 * fallback providers both run sequentially for up to 20s each = 40s total).
 */
export const EVALUATION_LEASE_BUFFER_MS = 45_000;
export const EVALUATION_LEASE_DURATION_MS = 65_000;

export const evaluationBreakdownInputSchema = z.object({
  recognizabilityScore: z.number().int().min(0).max(40),
  keyFeaturesScore: z.number().int().min(0).max(30),
  relevanceScore: z.number().int().min(0).max(15),
  completenessScore: z.number().int().min(0).max(15),
});

export const playerEvaluationScoreInputSchema = z.object({
  submissionId: z.string().trim().min(1),
  guestId: z.string().trim().min(1),
  totalScore: z.number().int().min(0).max(MAX_ROUND_SCORE),
  breakdown: evaluationBreakdownInputSchema.optional(),
});

export const evaluationResultInputSchema = z
  .object({
    roomId: z.string().trim().min(1),
    matchId: z.string().trim().min(1),
    roundId: z.string().trim().min(1),
    modelId: z.string().trim().min(1),
    rubricVersion: z.string().trim().min(1),
    scores: z
      .array(playerEvaluationScoreInputSchema)
      .length(MAX_PLAYERS_PER_ROOM),
  })
  .superRefine((data, ctx) => {
    const [first, second] = data.scores;
    if (first && second) {
      if (first.guestId === second.guestId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Round result scores must belong to two distinct players.',
          path: ['scores'],
        });
      }
      if (first.submissionId === second.submissionId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'Round result scores must reference two distinct submissions.',
          path: ['scores'],
        });
      }
    }
  });

export type EvaluationBreakdownInput = z.infer<
  typeof evaluationBreakdownInputSchema
>;

export type PlayerEvaluationScoreInput = z.infer<
  typeof playerEvaluationScoreInputSchema
>;

export type EvaluationResultInput = z.infer<typeof evaluationResultInputSchema>;

export interface JudgeSubmissionInput {
  readonly submissionId: string;
  readonly guestId: string;
  readonly isBlank: boolean;
  readonly imagePath: string | null;
}

export interface JudgeEvaluationRequest {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly targetWord: string;
  readonly difficulty: Difficulty;
  readonly submissions: readonly [JudgeSubmissionInput, JudgeSubmissionInput];
}

export interface JudgeSubmissionRequest {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly targetWord: string;
  readonly difficulty: Difficulty;
  readonly modelId: string;
  readonly rubricVersion: string;
  readonly submission: JudgeSubmissionInput;
}

export interface JudgeSubmissionResult {
  readonly modelId: string;
  readonly rubricVersion: string;
  readonly score: PlayerEvaluationScoreInput;
  readonly actualProvider?: string;
  readonly actualModelId?: string;
  readonly fallbackUsed?: boolean;
  readonly primaryFailureCategory?: string | null;
}

/**
 * Provider-independent judge boundary consumed by the match engine.
 * Evaluates submissions independently and returns validated official score
 * inputs without exposing provider SDKs or mutating match state.
 *
 * Orchestrator note (M5.6C.2/C.3): when persisting a zero-score result for a
 * blank submission, use a conditional update matching `submissionId` and
 * `status = 'PENDING'` so it cannot overwrite another worker's claimed or
 * completed state.
 */
export interface DrawingJudge {
  readonly modelId?: string;
  readonly rubricVersion?: string;
  evaluateSubmission(
    request: JudgeSubmissionRequest,
  ): Promise<JudgeSubmissionResult>;
  evaluateRound(
    request: JudgeEvaluationRequest,
  ): Promise<EvaluationResultInput>;
}
