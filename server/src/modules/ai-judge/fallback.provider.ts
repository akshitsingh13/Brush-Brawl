import { AppError } from '../../middleware/errorHandler.js';
import {
  evaluationResultInputSchema,
  type DrawingJudge,
  type EvaluationResultInput,
  type JudgeEvaluationRequest,
  type JudgeSubmissionRequest,
  type JudgeSubmissionResult,
} from './judge.contract.js';
import {
  JudgeProviderError,
  type JudgeFailureCategory,
} from './judge.schema.js';
import { ProviderAvailabilityTracker } from './providerAvailability.js';

const FALLBACK_ELIGIBLE_CATEGORIES: ReadonlySet<JudgeFailureCategory> =
  new Set<JudgeFailureCategory>([
    'PROVIDER_UNAVAILABLE',
    'RATE_LIMITED',
    'QUOTA_EXHAUSTED',
    'TIMEOUT',
    'NETWORK_FAILURE',
    'INVALID_RESPONSE',
    'AUTH_FAILURE',
  ]);

export interface FallbackDrawingJudgeOptions {
  readonly primary: DrawingJudge;
  readonly fallback: DrawingJudge;
  readonly primaryProviderName: string;
  readonly fallbackProviderName: string;
  readonly primaryAvailability?: ProviderAvailabilityTracker;
  readonly now?: () => Date;
}

/**
 * Provider-independent judge wrapper that tries the primary provider first
 * and falls back to the secondary provider on eligible provider failures.
 *
 * Uses a bounded per-process `ProviderAvailabilityTracker` for primary
 * `AUTH_FAILURE` cooldowns (60s default, no background polling loop) so
 * demonstrably invalid primary credentials are not hammered on every request
 * while keeping the fallback provider active.
 *
 * Preserves the primary provider's `modelId` and `rubricVersion` as the
 * round's pinned identifiers so existing PostgreSQL consistency checks,
 * attempt-token fencing, and result handoff require no schema migration.
 * Actual provider/model attribution is returned on `JudgeSubmissionResult`
 * and emitted in structured, sanitized server logs.
 */
export class FallbackDrawingJudgeProvider implements DrawingJudge {
  private readonly primary: DrawingJudge;
  private readonly fallback: DrawingJudge;
  private readonly primaryProviderName: string;
  private readonly fallbackProviderName: string;
  private readonly primaryAvailability: ProviderAvailabilityTracker;
  private readonly now: () => Date;
  readonly modelId: string;
  readonly rubricVersion: string;

  constructor(options: FallbackDrawingJudgeOptions) {
    if (!options.primary.modelId || !options.primary.rubricVersion) {
      throw new AppError(
        500,
        'INTERNAL_ERROR',
        'Primary drawing judge must expose modelId and rubricVersion.',
      );
    }
    this.primary = options.primary;
    this.fallback = options.fallback;
    this.primaryProviderName = options.primaryProviderName;
    this.fallbackProviderName = options.fallbackProviderName;
    this.primaryAvailability =
      options.primaryAvailability ?? new ProviderAvailabilityTracker();
    this.now = options.now ?? (() => new Date());
    this.modelId = options.primary.modelId;
    this.rubricVersion = options.primary.rubricVersion;
  }

  private async runFallback(
    request: JudgeSubmissionRequest,
    primaryFailureCategory: JudgeFailureCategory,
  ): Promise<JudgeSubmissionResult> {
    try {
      const fallbackResult = await this.fallback.evaluateSubmission({
        ...request,
        modelId: this.fallback.modelId ?? request.modelId,
        rubricVersion: this.fallback.rubricVersion ?? request.rubricVersion,
      });

      console.info(
        '[judge-fallback] evaluation completed via fallback',
        JSON.stringify({
          roomId: request.roomId,
          roundId: request.roundId,
          submissionId: request.submission.submissionId,
          provider: this.fallbackProviderName,
          modelId: fallbackResult.actualModelId ?? fallbackResult.modelId,
          fallbackUsed: true,
          primaryFailureCategory,
        }),
      );

      // Do NOT mark primaryAvailability as available when fallback succeeds.
      return {
        modelId: this.modelId,
        rubricVersion: this.rubricVersion,
        score: fallbackResult.score,
        actualProvider: this.fallbackProviderName,
        actualModelId: fallbackResult.actualModelId ?? fallbackResult.modelId,
        fallbackUsed: true,
        primaryFailureCategory,
      };
    } catch (fallbackError) {
      console.warn(
        '[judge-fallback] fallback provider also failed',
        JSON.stringify({
          roomId: request.roomId,
          roundId: request.roundId,
          submissionId: request.submission.submissionId,
          primaryFailureCategory,
          fallbackProvider: this.fallbackProviderName,
          fallbackModelId: this.fallback.modelId ?? 'unknown',
          fallbackFailureCategory:
            fallbackError instanceof JudgeProviderError
              ? fallbackError.failureCategory
              : 'UNKNOWN',
        }),
      );
      throw fallbackError;
    }
  }

  async evaluateSubmission(
    request: JudgeSubmissionRequest,
  ): Promise<JudgeSubmissionResult> {
    if (request.modelId.trim() !== this.modelId) {
      throw new AppError(
        409,
        'CONFLICT',
        `Configured judge modelId (${this.modelId}) does not match requested modelId (${request.modelId}).`,
      );
    }
    if (request.rubricVersion.trim() !== this.rubricVersion) {
      throw new AppError(
        409,
        'CONFLICT',
        `Configured judge rubricVersion (${this.rubricVersion}) does not match requested rubricVersion (${request.rubricVersion}).`,
      );
    }

    const requestNow = this.now();
    const primaryStatus = this.primaryAvailability.getStatus(requestNow);
    if (!primaryStatus.available && primaryStatus.reason === 'AUTH_FAILURE') {
      console.warn(
        '[judge-fallback] primary skipped due to active AUTH_FAILURE cooldown',
        JSON.stringify({
          roomId: request.roomId,
          roundId: request.roundId,
          submissionId: request.submission.submissionId,
          primaryProvider: this.primaryProviderName,
          primaryModelId: this.modelId,
          fallbackProvider: this.fallbackProviderName,
          fallbackModelId: this.fallback.modelId ?? 'unknown',
        }),
      );
      return this.runFallback(request, 'AUTH_FAILURE');
    }

    const requestStartedAtMs = requestNow.getTime();
    try {
      const result = await this.primary.evaluateSubmission(request);
      this.primaryAvailability.markAvailable(requestStartedAtMs);
      return {
        ...result,
        modelId: this.modelId,
        rubricVersion: this.rubricVersion,
        actualProvider: result.actualProvider ?? this.primaryProviderName,
        actualModelId: result.actualModelId ?? result.modelId,
        fallbackUsed: false,
        primaryFailureCategory: null,
      };
    } catch (primaryError) {
      if (
        !(primaryError instanceof JudgeProviderError) ||
        !FALLBACK_ELIGIBLE_CATEGORIES.has(primaryError.failureCategory)
      ) {
        throw primaryError;
      }

      if (primaryError.failureCategory === 'AUTH_FAILURE') {
        this.primaryAvailability.markUnavailable({
          category: 'AUTH_FAILURE',
          now: this.now(),
        });
      }

      console.warn(
        '[judge-fallback] primary provider failed; invoking fallback',
        JSON.stringify({
          roomId: request.roomId,
          roundId: request.roundId,
          submissionId: request.submission.submissionId,
          primaryProvider: this.primaryProviderName,
          primaryModelId: this.modelId,
          primaryFailureCategory: primaryError.failureCategory,
          fallbackProvider: this.fallbackProviderName,
          fallbackModelId: this.fallback.modelId ?? 'unknown',
        }),
      );

      return this.runFallback(request, primaryError.failureCategory);
    }
  }

  async evaluateRound(
    request: JudgeEvaluationRequest,
  ): Promise<EvaluationResultInput> {
    const [first, second] = request.submissions;
    const firstResult = await this.evaluateSubmission({
      roomId: request.roomId,
      matchId: request.matchId,
      roundId: request.roundId,
      targetWord: request.targetWord,
      difficulty: request.difficulty,
      modelId: this.modelId,
      rubricVersion: this.rubricVersion,
      submission: first,
    });
    const secondResult = await this.evaluateSubmission({
      roomId: request.roomId,
      matchId: request.matchId,
      roundId: request.roundId,
      targetWord: request.targetWord,
      difficulty: request.difficulty,
      modelId: this.modelId,
      rubricVersion: this.rubricVersion,
      submission: second,
    });

    return evaluationResultInputSchema.parse({
      roomId: request.roomId,
      matchId: request.matchId,
      roundId: request.roundId,
      modelId: this.modelId,
      rubricVersion: this.rubricVersion,
      scores: [firstResult.score, secondResult.score],
    });
  }
}
