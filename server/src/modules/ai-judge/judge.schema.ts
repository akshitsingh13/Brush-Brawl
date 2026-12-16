import type { ApiErrorCode } from '@draw-battle/shared';
import { z } from 'zod';
import { AppError } from '../../middleware/errorHandler.js';
import {
  evaluationBreakdownInputSchema,
  playerEvaluationScoreInputSchema,
  type JudgeSubmissionInput,
  type PlayerEvaluationScoreInput,
} from './judge.contract.js';
import { RUBRIC_WEIGHTS } from './judge.prompt.js';

export type JudgeFailureCategory =
  | 'INVALID_RESPONSE'
  | 'PARSE_FAILURE'
  | 'SCHEMA_VALIDATION_FAILURE'
  | 'SCORE_VALIDATION_FAILURE'
  | 'PROVIDER_REFUSAL'
  | 'INCOMPLETE_RESPONSE'
  | 'AUTH_FAILURE'
  | 'RATE_LIMITED'
  | 'PROVIDER_UNAVAILABLE'
  | 'NETWORK_FAILURE'
  | 'TIMEOUT';

const RETRYABLE_JUDGE_FAILURE_CATEGORIES: ReadonlySet<JudgeFailureCategory> =
  new Set([
    'TIMEOUT',
    'NETWORK_FAILURE',
    'RATE_LIMITED',
    'PROVIDER_UNAVAILABLE',
    'INCOMPLETE_RESPONSE',
    'PARSE_FAILURE',
  ]);

/**
 * Returns whether a classified provider failure is eligible for bounded
 * automatic retry in M5.6D.
 */
export function isRetryableJudgeFailure(
  category: JudgeFailureCategory,
): boolean {
  return RETRYABLE_JUDGE_FAILURE_CATEGORIES.has(category);
}

/**
 * Classified AI-judge error extending `AppError` so Express handlers and match
 * callers receive sanitized errors with a stable internal `failureCategory`.
 */
export class JudgeProviderError extends AppError {
  readonly failureCategory: JudgeFailureCategory;

  constructor(
    statusCode: number,
    code: ApiErrorCode,
    failureCategory: JudgeFailureCategory,
    message: string,
  ) {
    super(statusCode, code, message);
    this.name = 'JudgeProviderError';
    this.failureCategory = failureCategory;
  }
}

/**
 * Strict Zod schema for structured AI judge responses.
 * Rejects extra fields, non-integers, strings, NaN/Infinity, and empty reasoning.
 */
export const judgeStructuredOutputSchema = z
  .object({
    recognizability: z
      .number()
      .int()
      .min(0)
      .max(RUBRIC_WEIGHTS.recognizability),
    keyVisualFeatures: z
      .number()
      .int()
      .min(0)
      .max(RUBRIC_WEIGHTS.keyVisualFeatures),
    relevance: z.number().int().min(0).max(RUBRIC_WEIGHTS.relevance),
    completeness: z.number().int().min(0).max(RUBRIC_WEIGHTS.completeness),
    totalScore: z.number().int().min(0).max(RUBRIC_WEIGHTS.total),
    reasoning: z.string().trim().min(1),
  })
  .strict();

export type JudgeStructuredOutput = z.infer<typeof judgeStructuredOutputSchema>;

/**
 * Parses and validates raw model JSON text against the strict rubric schema
 * and verifies that `totalScore` equals the sum of the four component scores.
 */
export function parseAndValidateJudgeJson(
  rawContent: string,
  submission: JudgeSubmissionInput,
): PlayerEvaluationScoreInput {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawContent);
  } catch {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'PARSE_FAILURE',
      'AI judging provider returned invalid JSON.',
    );
  }

  if (
    !parsedJson ||
    typeof parsedJson !== 'object' ||
    Array.isArray(parsedJson)
  ) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider returned a non-object JSON payload.',
    );
  }

  const schemaResult = judgeStructuredOutputSchema.safeParse(parsedJson);
  if (!schemaResult.success) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'SCHEMA_VALIDATION_FAILURE',
      'AI judging provider returned invalid or out-of-range evaluation fields.',
    );
  }

  const output = schemaResult.data;
  const breakdown = evaluationBreakdownInputSchema.parse({
    recognizabilityScore: output.recognizability,
    keyFeaturesScore: output.keyVisualFeatures,
    relevanceScore: output.relevance,
    completenessScore: output.completeness,
  });

  const computedTotal =
    breakdown.recognizabilityScore +
    breakdown.keyFeaturesScore +
    breakdown.relevanceScore +
    breakdown.completenessScore;

  if (output.totalScore !== computedTotal) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'SCORE_VALIDATION_FAILURE',
      'AI judging provider returned an inconsistent totalScore.',
    );
  }

  return playerEvaluationScoreInputSchema.parse({
    submissionId: submission.submissionId,
    guestId: submission.guestId,
    totalScore: computedTotal,
    breakdown,
  });
}
