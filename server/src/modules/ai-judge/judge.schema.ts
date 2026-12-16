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
  | 'QUOTA_EXHAUSTED'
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

const MAX_AUTOMATIC_ATTEMPTS_BY_CATEGORY: Readonly<
  Record<JudgeFailureCategory, number>
> = {
  TIMEOUT: 3,
  NETWORK_FAILURE: 3,
  RATE_LIMITED: 3,
  QUOTA_EXHAUSTED: 1,
  PROVIDER_UNAVAILABLE: 3,
  INCOMPLETE_RESPONSE: 3,
  PARSE_FAILURE: 2,
  SCHEMA_VALIDATION_FAILURE: 1,
  SCORE_VALIDATION_FAILURE: 1,
  AUTH_FAILURE: 1,
  INVALID_RESPONSE: 1,
  PROVIDER_REFUSAL: 1,
};

const BASE_RETRY_BACKOFF_MS: Readonly<Record<JudgeFailureCategory, number>> = {
  TIMEOUT: 1_500,
  NETWORK_FAILURE: 1_500,
  RATE_LIMITED: 5_000,
  QUOTA_EXHAUSTED: 0,
  PROVIDER_UNAVAILABLE: 2_000,
  INCOMPLETE_RESPONSE: 1_500,
  PARSE_FAILURE: 1_500,
  SCHEMA_VALIDATION_FAILURE: 0,
  SCORE_VALIDATION_FAILURE: 0,
  AUTH_FAILURE: 0,
  INVALID_RESPONSE: 0,
  PROVIDER_REFUSAL: 0,
};

const MAX_RETRY_BACKOFF_MS = 20_000;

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
 * Returns the maximum total automatic attempts (including the initial attempt)
 * permitted for a classified failure category.
 */
export function getMaxAutomaticAttempts(
  category: JudgeFailureCategory | null,
): number {
  if (!category) {
    return 1;
  }
  return MAX_AUTOMATIC_ATTEMPTS_BY_CATEGORY[category];
}

/**
 * Computes deterministic exponential backoff in milliseconds after `attempts`
 * have completed for a retryable failure category.
 */
export function computeRetryBackoffMs(
  category: JudgeFailureCategory | null,
  attempts: number,
): number {
  if (!category || !isRetryableJudgeFailure(category) || attempts <= 0) {
    return 0;
  }
  const baseMs = BASE_RETRY_BACKOFF_MS[category];
  if (baseMs <= 0) {
    return 0;
  }
  const multiplier = Math.pow(2, Math.max(0, attempts - 1));
  return Math.min(baseMs * multiplier, MAX_RETRY_BACKOFF_MS);
}

/**
 * Computes the earliest timestamp at which a `FAILED` evaluation may be
 * automatically retried, or `null` if it is not eligible for automatic retry.
 */
export function getNextAutomaticRetryAt(params: {
  readonly failureCategory: JudgeFailureCategory | null;
  readonly isRetryable: boolean | null;
  readonly attempts: number;
  readonly lastAttemptAt: Date | null;
}): Date | null {
  if (
    params.isRetryable !== true ||
    params.failureCategory === null ||
    !isRetryableJudgeFailure(params.failureCategory) ||
    params.attempts <= 0 ||
    params.lastAttemptAt === null
  ) {
    return null;
  }

  const maxAttempts = getMaxAutomaticAttempts(params.failureCategory);
  if (params.attempts >= maxAttempts) {
    return null;
  }

  const backoffMs = computeRetryBackoffMs(
    params.failureCategory,
    params.attempts,
  );
  return new Date(params.lastAttemptAt.getTime() + backoffMs);
}

/**
 * Classified AI-judge error extending `AppError` so Express handlers and match
 * callers receive sanitized errors with a stable internal `failureCategory`.
 */
export class JudgeProviderError extends AppError {
  readonly failureCategory: JudgeFailureCategory;
  readonly retryAfterMs: number | null;

  constructor(
    statusCode: number,
    code: ApiErrorCode,
    failureCategory: JudgeFailureCategory,
    message: string,
    options: { readonly retryAfterMs?: number | null } = {},
  ) {
    super(statusCode, code, message);
    this.name = 'JudgeProviderError';
    this.failureCategory = failureCategory;
    this.retryAfterMs =
      typeof options.retryAfterMs === 'number' &&
      Number.isFinite(options.retryAfterMs) &&
      options.retryAfterMs > 0
        ? Math.round(options.retryAfterMs)
        : null;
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
