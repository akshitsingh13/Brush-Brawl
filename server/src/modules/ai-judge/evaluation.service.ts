import { randomUUID } from 'node:crypto';
import {
  roundEvaluationStatusPayloadSchema,
  type EvaluationFailureReason,
  type GuestIdentity,
  type PublicSubmissionEvaluationState,
  type RoundEvaluationStatusPayload,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import {
  Prisma,
  type EvaluationStatus,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { authorizeRoomMember } from '../rooms/room.authorization.js';
import {
  EVALUATION_LEASE_DURATION_MS,
  evaluationResultInputSchema,
  playerEvaluationScoreInputSchema,
  type DrawingJudge,
  type EvaluationResultInput,
  type JudgeEvaluationRequest,
  type JudgeSubmissionRequest,
  type PlayerEvaluationScoreInput,
} from './judge.contract.js';
import {
  getNextAutomaticRetryAt,
  isRetryableJudgeFailure,
  JudgeProviderError,
  type JudgeFailureCategory,
} from './judge.schema.js';
import {
  defaultProviderAvailabilityTracker,
  type ProviderAvailabilityTracker,
} from './providerAvailability.js';

const MAX_EVALUATION_LEASE_DURATION_MS = 300_000;
export const DEFAULT_MAX_CONCURRENT_EVALUATIONS = 2;

const DB_ERROR_NAMES = new Set([
  'PrismaClientKnownRequestError',
  'PrismaClientUnknownRequestError',
  'PrismaClientRustPanicError',
  'PrismaClientInitializationError',
  'DatabaseError',
]);

const DB_ERROR_CODE_PATTERN =
  /^(P\d{4}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|57P\d{2}|08\d{3}|40\d{3}|23\d{3})$/;

export class EvaluationPersistenceError extends AppError {
  constructor(message = 'Failed to persist evaluation state.') {
    super(500, 'INTERNAL_ERROR', message);
    this.name = 'EvaluationPersistenceError';
  }
}

function isDatabaseError(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientValidationError ||
    (error instanceof Error && error.name === 'PrismaClientValidationError')
  ) {
    return false;
  }

  if (
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientRustPanicError ||
    error instanceof Prisma.PrismaClientInitializationError
  ) {
    return true;
  }

  if (!(error instanceof Error)) {
    return false;
  }

  if (DB_ERROR_NAMES.has(error.name)) {
    return true;
  }

  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && DB_ERROR_CODE_PATTERN.test(code);
}

async function runDbOperation<T>(
  operation: () => Promise<T>,
  sanitizedMessage: string,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (isDatabaseError(error)) {
      throw new EvaluationPersistenceError(sanitizedMessage);
    }
    throw error;
  }
}

/**
 * Per-process in-memory concurrency limiter for external AI judge calls.
 * Bounds simultaneous open provider requests within a single Node.js process;
 * not a distributed lock or an RPM rate limiter.
 */
export class EvaluationConcurrencyLimiter {
  private readonly maxConcurrent: number;
  private activeCount = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(maxConcurrent = DEFAULT_MAX_CONCURRENT_EVALUATIONS) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent <= 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'maxConcurrentEvaluations must be a positive integer.',
      );
    }
    this.maxConcurrent = maxConcurrent;
  }

  getActiveCount(): number {
    return this.activeCount;
  }

  async acquire(): Promise<() => void> {
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount += 1;
      return this.createRelease();
    }

    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    return this.createRelease();
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.waiters.shift();
      if (next) {
        // Transfer the active slot directly to the next FIFO waiter so
        // activeCount never dips below maxConcurrent before its microtask runs.
        next();
      } else {
        this.activeCount -= 1;
      }
    };
  }
}

export type EvaluationPrismaClient = Pick<
  PrismaClient,
  'round' | 'evaluation' | '$transaction'
>;

export interface EnsureRoundEvaluationsParams {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly modelId: string;
  readonly rubricVersion: string;
}

export interface EvaluationRecordSnapshot {
  readonly id: string;
  readonly submissionId: string;
  readonly modelId: string;
  readonly rubricVersion: string;
  readonly status: EvaluationStatus;
  readonly attempts: number;
  readonly attemptToken: string | null;
  readonly processingStartedAt: Date | null;
  readonly leaseExpiresAt: Date | null;
  readonly lastAttemptAt: Date | null;
  readonly recognizabilityScore: number | null;
  readonly keyFeaturesScore: number | null;
  readonly relevanceScore: number | null;
  readonly completenessScore: number | null;
  readonly totalScore: number | null;
  readonly failureCategory: string | null;
  readonly isRetryable: boolean | null;
  readonly errorMessage: string | null;
}

export interface EnsureRoundEvaluationsResult {
  readonly roundId: string;
  readonly matchId: string;
  readonly modelId: string;
  readonly rubricVersion: string;
  readonly evaluations: readonly [
    EvaluationRecordSnapshot,
    EvaluationRecordSnapshot,
  ];
}

export type EvaluationClaimMode =
  'initial_or_expired' | 'auto_retry' | 'manual_retry';

export interface ClaimEvaluationAttemptParams {
  readonly submissionId: string;
  readonly leaseDurationMs?: number;
  readonly attemptToken?: string;
  readonly mode?: EvaluationClaimMode;
}

export type ClaimEvaluationAttemptResult =
  | {
      readonly claimed: true;
      readonly attemptToken: string;
      readonly attempts: number;
      readonly processingStartedAt: Date;
      readonly leaseExpiresAt: Date;
    }
  | {
      readonly claimed: false;
      readonly reason:
        | 'NOT_FOUND'
        | 'ALREADY_SUCCEEDED'
        | 'ALREADY_FAILED'
        | 'ACTIVE_LEASE'
        | 'INCONSISTENT_STATE'
        | 'RETRY_NOT_DUE'
        | 'RETRY_EXHAUSTED'
        | 'MANUAL_RETRY_EXHAUSTED';
      readonly nextRetryAt?: Date;
    };

export interface EvaluationServiceDeps {
  readonly prisma?: EvaluationPrismaClient;
  readonly now?: () => Date;
}

export interface EvaluationExecutionDeps extends EvaluationServiceDeps {
  readonly drawingJudge: DrawingJudge;
  readonly leaseDurationMs?: number;
  readonly concurrencyLimiter?: EvaluationConcurrencyLimiter;
  readonly claimMode?: EvaluationClaimMode;
  readonly enableAutomaticRetries?: boolean;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly providerAvailability?: ProviderAvailabilityTracker;
  readonly onAttemptClaimed?: () => void | Promise<void>;
}

export type ManualRetryPrismaClient = EvaluationPrismaClient &
  Pick<PrismaClient, 'room' | 'roomMembership'>;

export interface ManualRetryParams {
  readonly roomId: string;
  readonly matchId?: string;
  readonly roundId: string;
  readonly submissionId: string;
}

export interface ManualRetryDeps extends Omit<
  EvaluationExecutionDeps,
  'prisma' | 'claimMode'
> {
  readonly prisma?: ManualRetryPrismaClient;
}

export type EvaluateSingleSubmissionOutcome =
  | {
      readonly status: 'SUCCEEDED';
      readonly submissionId: string;
      readonly guestId: string;
      readonly alreadySucceeded: boolean;
      readonly score: PlayerEvaluationScoreInput;
    }
  | {
      readonly status: 'FAILED';
      readonly submissionId: string;
      readonly guestId: string;
      readonly alreadyFailed: boolean;
      readonly failureCategory: JudgeFailureCategory | null;
      readonly isRetryable: boolean;
      readonly errorMessage: string;
    }
  | {
      readonly status:
        | 'SKIPPED_ACTIVE_LEASE'
        | 'STALE_ATTEMPT_FENCED'
        | 'NOT_FOUND'
        | 'INCONSISTENT_STATE';
      readonly submissionId: string;
      readonly guestId: string;
    };

export type RoundSubmissionOutcome =
  | EvaluateSingleSubmissionOutcome
  | {
      readonly status: 'PERSISTENCE_ERROR';
      readonly submissionId: string;
      readonly guestId: string;
      readonly errorMessage: string;
    }
  | {
      readonly status: 'INTERNAL_ERROR';
      readonly submissionId: string;
      readonly guestId: string;
      readonly errorMessage: string;
    };

export interface EvaluateRoundSubmissionsOutcome {
  readonly roundId: string;
  readonly matchId: string;
  readonly modelId: string;
  readonly rubricVersion: string;
  readonly results: readonly [RoundSubmissionOutcome, RoundSubmissionOutcome];
}

export interface ReadRoundResultInputParams {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
}

function toEvaluationSnapshot(row: {
  id: string;
  submissionId: string;
  modelId: string;
  rubricVersion: string;
  status: EvaluationStatus;
  attempts: number;
  attemptToken: string | null;
  processingStartedAt: Date | null;
  leaseExpiresAt: Date | null;
  lastAttemptAt: Date | null;
  recognizabilityScore?: number | null;
  keyFeaturesScore?: number | null;
  relevanceScore?: number | null;
  completenessScore?: number | null;
  totalScore: number | null;
  failureCategory?: string | null;
  isRetryable?: boolean | null;
  errorMessage?: string | null;
}): EvaluationRecordSnapshot {
  return {
    id: row.id,
    submissionId: row.submissionId,
    modelId: row.modelId,
    rubricVersion: row.rubricVersion,
    status: row.status,
    attempts: row.attempts,
    attemptToken: row.attemptToken,
    processingStartedAt: row.processingStartedAt,
    leaseExpiresAt: row.leaseExpiresAt,
    lastAttemptAt: row.lastAttemptAt,
    recognizabilityScore: row.recognizabilityScore ?? null,
    keyFeaturesScore: row.keyFeaturesScore ?? null,
    relevanceScore: row.relevanceScore ?? null,
    completenessScore: row.completenessScore ?? null,
    totalScore: row.totalScore,
    failureCategory: row.failureCategory ?? null,
    isRetryable: row.isRetryable ?? null,
    errorMessage: row.errorMessage ?? null,
  };
}

function assertConsistentEvaluationConfig(
  evaluation: { modelId: string; rubricVersion: string },
  expectedModelId: string,
  expectedRubricVersion: string,
): void {
  if (
    evaluation.modelId !== expectedModelId ||
    evaluation.rubricVersion !== expectedRubricVersion
  ) {
    throw new AppError(
      409,
      'CONFLICT',
      'Evaluation configuration conflicts with the pinned model or rubric version.',
    );
  }
}

function buildZeroScore(
  submissionId: string,
  guestId: string,
): PlayerEvaluationScoreInput {
  return {
    submissionId,
    guestId,
    totalScore: 0,
    breakdown: {
      recognizabilityScore: 0,
      keyFeaturesScore: 0,
      relevanceScore: 0,
      completenessScore: 0,
    },
  };
}

function snapshotToPersistedOutcome(
  row: EvaluationRecordSnapshot,
  guestId: string,
): EvaluateSingleSubmissionOutcome {
  if (row.status === 'SUCCEEDED' && row.totalScore !== null) {
    const hasBreakdown =
      row.recognizabilityScore !== null &&
      row.keyFeaturesScore !== null &&
      row.relevanceScore !== null &&
      row.completenessScore !== null;
    return {
      status: 'SUCCEEDED',
      submissionId: row.submissionId,
      guestId,
      alreadySucceeded: true,
      score: playerEvaluationScoreInputSchema.parse({
        submissionId: row.submissionId,
        guestId,
        totalScore: row.totalScore,
        ...(hasBreakdown
          ? {
              breakdown: {
                recognizabilityScore: row.recognizabilityScore!,
                keyFeaturesScore: row.keyFeaturesScore!,
                relevanceScore: row.relevanceScore!,
                completenessScore: row.completenessScore!,
              },
            }
          : {}),
      }),
    };
  }

  if (row.status === 'FAILED') {
    return {
      status: 'FAILED',
      submissionId: row.submissionId,
      guestId,
      alreadyFailed: true,
      failureCategory: (row.failureCategory as JudgeFailureCategory) ?? null,
      isRetryable: row.isRetryable ?? false,
      errorMessage: row.errorMessage ?? 'AI evaluation failed.',
    };
  }

  if (row.status === 'PROCESSING') {
    return {
      status:
        row.leaseExpiresAt === null
          ? 'INCONSISTENT_STATE'
          : 'SKIPPED_ACTIVE_LEASE',
      submissionId: row.submissionId,
      guestId,
    };
  }

  return {
    status: 'INCONSISTENT_STATE',
    submissionId: row.submissionId,
    guestId,
  };
}

function classifyExecutionError(error: unknown): {
  readonly failureCategory: JudgeFailureCategory | null;
  readonly isRetryable: boolean;
  readonly errorMessage: string;
} {
  if (error instanceof JudgeProviderError) {
    return {
      failureCategory: error.failureCategory,
      isRetryable: isRetryableJudgeFailure(error.failureCategory),
      errorMessage: error.message,
    };
  }

  if (error instanceof AppError) {
    return {
      failureCategory: null,
      isRetryable: false,
      errorMessage: error.message,
    };
  }

  return {
    failureCategory: null,
    isRetryable: false,
    errorMessage: 'Unexpected internal evaluation error.',
  };
}

/**
 * Coordinates durable per-submission evaluation lifecycle state in PostgreSQL.
 * Uses short transactions for row creation, atomic lease claims, and fenced
 * result persistence without holding DB transactions across external I/O.
 */
export class EvaluationService {
  private readonly defaultLimiter: EvaluationConcurrencyLimiter;

  constructor(options?: { readonly maxConcurrentEvaluations?: number }) {
    this.defaultLimiter = new EvaluationConcurrencyLimiter(
      options?.maxConcurrentEvaluations ?? DEFAULT_MAX_CONCURRENT_EVALUATIONS,
    );
  }

  async ensureRoundEvaluations(
    params: EnsureRoundEvaluationsParams,
    deps: EvaluationServiceDeps = {},
  ): Promise<EnsureRoundEvaluationsResult> {
    const modelId = params.modelId.trim();
    const rubricVersion = params.rubricVersion.trim();
    if (!modelId || !rubricVersion) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'modelId and rubricVersion are required to initialize round evaluations.',
      );
    }

    const prisma = deps.prisma ?? getPrismaClient();

    return runDbOperation(
      () =>
        prisma.$transaction(async (tx) => {
          const round = await tx.round.findUnique({
            where: { id: params.roundId },
            include: {
              match: true,
              submissions: {
                include: {
                  evaluation: true,
                },
              },
            },
          });

          if (
            !round ||
            round.matchId !== params.matchId ||
            round.match.roomId !== params.roomId
          ) {
            throw new AppError(
              404,
              'NOT_FOUND',
              'Round not found for this room and match.',
            );
          }

          if (round.status !== 'ENDED') {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot initialize evaluations when round is in state ${round.status}.`,
            );
          }

          if (round.match.status !== 'EVALUATING') {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot initialize evaluations when match is in state ${round.match.status}.`,
            );
          }

          if (round.match.playerOneGuestId === round.match.playerTwoGuestId) {
            throw new AppError(
              409,
              'CONFLICT',
              'Match participants must be two distinct players.',
            );
          }

          const p1Subs = round.submissions.filter(
            (s) =>
              s.roundId === round.id &&
              s.guestId === round.match.playerOneGuestId,
          );
          const p2Subs = round.submissions.filter(
            (s) =>
              s.roundId === round.id &&
              s.guestId === round.match.playerTwoGuestId,
          );

          if (
            round.submissions.length !== 2 ||
            p1Subs.length !== 1 ||
            p2Subs.length !== 1
          ) {
            throw new AppError(
              409,
              'CONFLICT',
              'Exactly one submission per match participant is required before evaluation.',
            );
          }

          const p1Sub = p1Subs[0]!;
          const p2Sub = p2Subs[0]!;

          const missingSubmissionIds: string[] = [];
          for (const sub of [p1Sub, p2Sub]) {
            if (sub.evaluation) {
              assertConsistentEvaluationConfig(
                sub.evaluation,
                modelId,
                rubricVersion,
              );
            } else {
              missingSubmissionIds.push(sub.id);
            }
          }

          if (missingSubmissionIds.length > 0) {
            await tx.evaluation.createMany({
              data: missingSubmissionIds.map((submissionId) => ({
                submissionId,
                modelId,
                rubricVersion,
                status: 'PENDING',
                attempts: 0,
              })),
              skipDuplicates: true,
            });
          }

          const persistedRows = await tx.evaluation.findMany({
            where: {
              submissionId: {
                in: [p1Sub.id, p2Sub.id],
              },
            },
          });

          const bySubmissionId = new Map(
            persistedRows.map((row) => [row.submissionId, row]),
          );
          const p1Eval = bySubmissionId.get(p1Sub.id);
          const p2Eval = bySubmissionId.get(p2Sub.id);

          if (!p1Eval || !p2Eval) {
            throw new AppError(
              500,
              'INTERNAL_ERROR',
              'Failed to initialize both round evaluation records.',
            );
          }

          assertConsistentEvaluationConfig(p1Eval, modelId, rubricVersion);
          assertConsistentEvaluationConfig(p2Eval, modelId, rubricVersion);

          return {
            roundId: round.id,
            matchId: round.matchId,
            modelId,
            rubricVersion,
            evaluations: [
              toEvaluationSnapshot(p1Eval),
              toEvaluationSnapshot(p2Eval),
            ],
          };
        }),
      'Failed to initialize round evaluation records.',
    );
  }

  async claimEvaluationAttempt(
    params: ClaimEvaluationAttemptParams,
    deps: EvaluationServiceDeps = {},
  ): Promise<ClaimEvaluationAttemptResult> {
    const submissionId = params.submissionId.trim();
    if (!submissionId) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'submissionId is required to claim an evaluation attempt.',
      );
    }

    const leaseDurationMs =
      params.leaseDurationMs ?? EVALUATION_LEASE_DURATION_MS;
    if (
      !Number.isFinite(leaseDurationMs) ||
      leaseDurationMs <= 0 ||
      leaseDurationMs > MAX_EVALUATION_LEASE_DURATION_MS
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `leaseDurationMs must be a positive number at most ${MAX_EVALUATION_LEASE_DURATION_MS}ms.`,
      );
    }

    const prisma = deps.prisma ?? getPrismaClient();
    const now = deps.now ? deps.now() : new Date();
    const attemptToken = params.attemptToken?.trim() || randomUUID();
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
    const mode: EvaluationClaimMode = params.mode ?? 'initial_or_expired';

    return runDbOperation(
      () =>
        prisma.$transaction(async (tx) => {
          if (mode === 'initial_or_expired') {
            const updated = await tx.evaluation.updateMany({
              where: {
                submissionId,
                OR: [
                  { status: 'PENDING' },
                  {
                    status: 'PROCESSING',
                    leaseExpiresAt: { lte: now },
                  },
                ],
              },
              data: {
                status: 'PROCESSING',
                attempts: { increment: 1 },
                attemptToken,
                processingStartedAt: now,
                leaseExpiresAt,
                lastAttemptAt: now,
              },
            });

            const current = await tx.evaluation.findUnique({
              where: { submissionId },
            });

            if (updated.count === 1 && current) {
              return {
                claimed: true,
                attemptToken,
                attempts: current.attempts,
                processingStartedAt: now,
                leaseExpiresAt,
              };
            }

            if (!current) {
              return { claimed: false, reason: 'NOT_FOUND' };
            }
            if (current.status === 'SUCCEEDED') {
              return { claimed: false, reason: 'ALREADY_SUCCEEDED' };
            }
            if (current.status === 'FAILED') {
              return { claimed: false, reason: 'ALREADY_FAILED' };
            }
            if (current.status === 'PROCESSING') {
              if (current.leaseExpiresAt === null) {
                return { claimed: false, reason: 'INCONSISTENT_STATE' };
              }
              return { claimed: false, reason: 'ACTIVE_LEASE' };
            }
            return { claimed: false, reason: 'INCONSISTENT_STATE' };
          }

          const existing = await tx.evaluation.findUnique({
            where: { submissionId },
          });

          if (!existing) {
            return { claimed: false, reason: 'NOT_FOUND' };
          }
          if (existing.status === 'SUCCEEDED') {
            return { claimed: false, reason: 'ALREADY_SUCCEEDED' };
          }
          if (existing.status === 'PROCESSING') {
            if (existing.leaseExpiresAt === null) {
              return { claimed: false, reason: 'INCONSISTENT_STATE' };
            }
            if (existing.leaseExpiresAt.getTime() > now.getTime()) {
              return { claimed: false, reason: 'ACTIVE_LEASE' };
            }
          }

          if (mode === 'auto_retry') {
            let whereClause: Prisma.EvaluationWhereInput;
            if (
              existing.status === 'PENDING' ||
              existing.status === 'PROCESSING'
            ) {
              whereClause = {
                submissionId,
                OR: [
                  { status: 'PENDING' },
                  {
                    status: 'PROCESSING',
                    leaseExpiresAt: { lte: now },
                  },
                ],
              };
            } else if (existing.status === 'FAILED') {
              if (
                existing.isRetryable === true &&
                (existing.failureCategory === null ||
                  existing.lastAttemptAt === null ||
                  existing.attempts <= 0)
              ) {
                return { claimed: false, reason: 'INCONSISTENT_STATE' };
              }
              const nextRetryAt = getNextAutomaticRetryAt({
                failureCategory:
                  (existing.failureCategory as JudgeFailureCategory | null) ??
                  null,
                isRetryable: existing.isRetryable,
                attempts: existing.attempts,
                lastAttemptAt: existing.lastAttemptAt,
              });
              if (nextRetryAt === null) {
                return { claimed: false, reason: 'RETRY_EXHAUSTED' };
              }
              if (now.getTime() < nextRetryAt.getTime()) {
                return {
                  claimed: false,
                  reason: 'RETRY_NOT_DUE',
                  nextRetryAt,
                };
              }
              whereClause = {
                submissionId,
                status: 'FAILED',
                attempts: existing.attempts,
                lastAttemptAt: existing.lastAttemptAt,
              };
            } else {
              return { claimed: false, reason: 'INCONSISTENT_STATE' };
            }

            const updated = await tx.evaluation.updateMany({
              where: whereClause,
              data: {
                status: 'PROCESSING',
                attempts: { increment: 1 },
                attemptToken,
                processingStartedAt: now,
                leaseExpiresAt,
                lastAttemptAt: now,
              },
            });
            const after = await tx.evaluation.findUnique({
              where: { submissionId },
            });
            if (updated.count === 1 && after) {
              return {
                claimed: true,
                attemptToken,
                attempts: after.attempts,
                processingStartedAt: now,
                leaseExpiresAt,
              };
            }
            if (after?.status === 'SUCCEEDED') {
              return { claimed: false, reason: 'ALREADY_SUCCEEDED' };
            }
            return { claimed: false, reason: 'ACTIVE_LEASE' };
          }

          // mode === 'manual_retry'
          if (existing.status !== 'FAILED') {
            return { claimed: false, reason: 'INCONSISTENT_STATE' };
          }
          if (existing.attempts <= 0) {
            return { claimed: false, reason: 'INCONSISTENT_STATE' };
          }
          if (existing.manualRetryBatchesUsed >= 1) {
            return { claimed: false, reason: 'MANUAL_RETRY_EXHAUSTED' };
          }

          const updated = await tx.evaluation.updateMany({
            where: {
              submissionId,
              status: 'FAILED',
              manualRetryBatchesUsed: 0,
              attempts: existing.attempts,
            },
            data: {
              status: 'PROCESSING',
              attempts: { increment: 1 },
              manualRetryBatchesUsed: { increment: 1 },
              attemptToken,
              processingStartedAt: now,
              leaseExpiresAt,
              lastAttemptAt: now,
            },
          });

          const after = await tx.evaluation.findUnique({
            where: { submissionId },
          });
          if (updated.count === 1 && after) {
            return {
              claimed: true,
              attemptToken,
              attempts: after.attempts,
              processingStartedAt: now,
              leaseExpiresAt,
            };
          }
          if (after?.status === 'SUCCEEDED') {
            return { claimed: false, reason: 'ALREADY_SUCCEEDED' };
          }
          if (after && after.manualRetryBatchesUsed >= 1) {
            return { claimed: false, reason: 'MANUAL_RETRY_EXHAUSTED' };
          }
          return { claimed: false, reason: 'ACTIVE_LEASE' };
        }),
      'Failed to claim evaluation attempt.',
    );
  }

  private async readPersistedOutcome(
    prisma: EvaluationPrismaClient,
    submissionId: string,
    guestId: string,
  ): Promise<EvaluateSingleSubmissionOutcome> {
    const row = await runDbOperation(
      () =>
        prisma.evaluation.findUnique({
          where: { submissionId },
        }),
      'Failed to read persisted evaluation state.',
    );

    if (!row) {
      return { status: 'NOT_FOUND', submissionId, guestId };
    }
    return snapshotToPersistedOutcome(toEvaluationSnapshot(row), guestId);
  }

  private async persistBlankSubmission(
    prisma: EvaluationPrismaClient,
    submissionId: string,
    guestId: string,
    now: Date,
  ): Promise<EvaluateSingleSubmissionOutcome> {
    const updated = await runDbOperation(
      () =>
        prisma.evaluation.updateMany({
          where: {
            submissionId,
            status: 'PENDING',
          },
          data: {
            status: 'SUCCEEDED',
            recognizabilityScore: 0,
            keyFeaturesScore: 0,
            relevanceScore: 0,
            completenessScore: 0,
            totalScore: 0,
            attemptToken: null,
            leaseExpiresAt: null,
            failureCategory: null,
            isRetryable: null,
            errorMessage: null,
            evaluatedAt: now,
          },
        }),
      'Failed to persist blank submission evaluation.',
    );

    if (updated.count === 1) {
      return {
        status: 'SUCCEEDED',
        submissionId,
        guestId,
        alreadySucceeded: false,
        score: buildZeroScore(submissionId, guestId),
      };
    }

    return this.readPersistedOutcome(prisma, submissionId, guestId);
  }

  async evaluateSubmissionAttempt(
    request: JudgeSubmissionRequest,
    deps: EvaluationExecutionDeps,
  ): Promise<EvaluateSingleSubmissionOutcome> {
    if (deps.enableAutomaticRetries) {
      return this.evaluateSubmissionWithRetries(request, deps);
    }
    return this.executeSingleSubmissionAttempt(request, deps);
  }

  private async evaluateSubmissionWithRetries(
    request: JudgeSubmissionRequest,
    deps: EvaluationExecutionDeps,
  ): Promise<EvaluateSingleSubmissionOutcome> {
    const prisma = deps.prisma ?? getPrismaClient();
    const sleep =
      deps.sleep ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

    let claimMode: EvaluationClaimMode = deps.claimMode ?? 'auto_retry';
    // Bounded by persisted maxAutomaticAttempts (at most 3 total attempts).
    for (let guard = 0; guard < 5; guard++) {
      const outcome = await this.executeSingleSubmissionAttempt(request, {
        ...deps,
        claimMode,
      });

      if (outcome.status !== 'FAILED') {
        return outcome;
      }

      const row = await runDbOperation(
        () =>
          prisma.evaluation.findUnique({
            where: { submissionId: request.submission.submissionId },
          }),
        'Failed to read evaluation retry state.',
      );

      if (!row || row.status !== 'FAILED') {
        return outcome;
      }

      const nextRetryAt = getNextAutomaticRetryAt({
        failureCategory:
          (row.failureCategory as JudgeFailureCategory | null) ?? null,
        isRetryable: row.isRetryable,
        attempts: row.attempts,
        lastAttemptAt: row.lastAttemptAt,
      });
      if (!nextRetryAt) {
        return outcome;
      }

      const nowMs = (deps.now ? deps.now() : new Date()).getTime();
      const delayMs = Math.max(0, nextRetryAt.getTime() - nowMs);
      if (delayMs > 0) {
        await sleep(delayMs);
      }
      claimMode = 'auto_retry';
    }

    return this.readPersistedOutcome(
      prisma,
      request.submission.submissionId,
      request.submission.guestId,
    );
  }

  private async executeSingleSubmissionAttempt(
    request: JudgeSubmissionRequest,
    deps: EvaluationExecutionDeps,
  ): Promise<EvaluateSingleSubmissionOutcome> {
    const prisma = deps.prisma ?? getPrismaClient();
    const now = deps.now ? deps.now() : new Date();
    const { submission } = request;
    const pinnedModelId = request.modelId.trim();
    const pinnedRubricVersion = request.rubricVersion.trim();

    if (
      deps.drawingJudge.modelId !== undefined &&
      deps.drawingJudge.modelId.trim() !== pinnedModelId
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'Configured judge modelId does not match pinned evaluation modelId.',
      );
    }
    if (
      deps.drawingJudge.rubricVersion !== undefined &&
      deps.drawingJudge.rubricVersion.trim() !== pinnedRubricVersion
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'Configured judge rubricVersion does not match pinned evaluation rubricVersion.',
      );
    }

    if (submission.isBlank) {
      return this.persistBlankSubmission(
        prisma,
        submission.submissionId,
        submission.guestId,
        now,
      );
    }

    const limiter = deps.concurrencyLimiter ?? this.defaultLimiter;

    type ExecutionStepResult =
      | {
          readonly kind: 'unclaimed';
          readonly outcome: EvaluateSingleSubmissionOutcome;
        }
      | {
          readonly kind: 'succeeded';
          readonly attemptToken: string;
          readonly score: PlayerEvaluationScoreInput;
        }
      | {
          readonly kind: 'failed';
          readonly attemptToken: string;
          readonly failureCategory: JudgeFailureCategory | null;
          readonly isRetryable: boolean;
          readonly errorMessage: string;
        };

    const executionResult: ExecutionStepResult = await (async () => {
      const release = await limiter.acquire();
      try {
        const claim = await this.claimEvaluationAttempt(
          {
            submissionId: submission.submissionId,
            leaseDurationMs: deps.leaseDurationMs,
            mode: deps.claimMode,
          },
          { prisma, now: deps.now },
        );

        if (!claim.claimed) {
          if (claim.reason === 'ACTIVE_LEASE') {
            return {
              kind: 'unclaimed',
              outcome: {
                status: 'SKIPPED_ACTIVE_LEASE',
                submissionId: submission.submissionId,
                guestId: submission.guestId,
              },
            };
          }
          if (claim.reason === 'NOT_FOUND') {
            return {
              kind: 'unclaimed',
              outcome: {
                status: 'NOT_FOUND',
                submissionId: submission.submissionId,
                guestId: submission.guestId,
              },
            };
          }
          if (claim.reason === 'INCONSISTENT_STATE') {
            return {
              kind: 'unclaimed',
              outcome: {
                status: 'INCONSISTENT_STATE',
                submissionId: submission.submissionId,
                guestId: submission.guestId,
              },
            };
          }

          const persisted = await this.readPersistedOutcome(
            prisma,
            submission.submissionId,
            submission.guestId,
          );
          return { kind: 'unclaimed', outcome: persisted };
        }

        if (deps.onAttemptClaimed) {
          await deps.onAttemptClaimed();
        }

        // External judge execution (outside any DB transaction or room lock)
        const availability =
          deps.providerAvailability ?? defaultProviderAvailabilityTracker;
        const requestStartedAtMs = (
          deps.now ? deps.now() : new Date()
        ).getTime();
        try {
          const judgeResult = await deps.drawingJudge.evaluateSubmission({
            ...request,
            modelId: pinnedModelId,
            rubricVersion: pinnedRubricVersion,
          });
          if (!judgeResult.fallbackUsed) {
            availability.markAvailable(requestStartedAtMs);
          }

          if (
            judgeResult.modelId !== pinnedModelId ||
            judgeResult.rubricVersion !== pinnedRubricVersion ||
            judgeResult.score.submissionId !== submission.submissionId ||
            judgeResult.score.guestId !== submission.guestId
          ) {
            return {
              kind: 'failed',
              attemptToken: claim.attemptToken,
              failureCategory: 'INVALID_RESPONSE',
              isRetryable: false,
              errorMessage:
                'AI judging provider returned mismatched evaluation metadata.',
            };
          }

          const parsedScore = playerEvaluationScoreInputSchema.safeParse(
            judgeResult.score,
          );
          if (!parsedScore.success) {
            return {
              kind: 'failed',
              attemptToken: claim.attemptToken,
              failureCategory: 'INVALID_RESPONSE',
              isRetryable: false,
              errorMessage:
                'AI judging provider returned an invalid evaluation score payload.',
            };
          }

          return {
            kind: 'succeeded',
            attemptToken: claim.attemptToken,
            score: parsedScore.data,
          };
        } catch (execError) {
          if (execError instanceof JudgeProviderError) {
            availability.markUnavailable({
              category: execError.failureCategory,
              retryAfterMs: execError.retryAfterMs,
              now: deps.now ? deps.now() : new Date(),
            });
          }
          const classified = classifyExecutionError(execError);
          return {
            kind: 'failed',
            attemptToken: claim.attemptToken,
            ...classified,
          };
        }
      } finally {
        release();
      }
    })();

    if (executionResult.kind === 'unclaimed') {
      return executionResult.outcome;
    }

    const persistNow = deps.now ? deps.now() : new Date();

    if (executionResult.kind === 'succeeded') {
      const { score, attemptToken } = executionResult;
      const updated = await runDbOperation(
        () =>
          prisma.evaluation.updateMany({
            where: {
              submissionId: submission.submissionId,
              status: 'PROCESSING',
              attemptToken,
            },
            data: {
              status: 'SUCCEEDED',
              recognizabilityScore:
                score.breakdown?.recognizabilityScore ?? null,
              keyFeaturesScore: score.breakdown?.keyFeaturesScore ?? null,
              relevanceScore: score.breakdown?.relevanceScore ?? null,
              completenessScore: score.breakdown?.completenessScore ?? null,
              totalScore: score.totalScore,
              attemptToken: null,
              leaseExpiresAt: null,
              failureCategory: null,
              isRetryable: null,
              errorMessage: null,
              evaluatedAt: persistNow,
            },
          }),
        'Failed to persist evaluation result.',
      );

      if (updated.count === 0) {
        return {
          status: 'STALE_ATTEMPT_FENCED',
          submissionId: submission.submissionId,
          guestId: submission.guestId,
        };
      }

      return {
        status: 'SUCCEEDED',
        submissionId: submission.submissionId,
        guestId: submission.guestId,
        alreadySucceeded: false,
        score,
      };
    }

    const { attemptToken, failureCategory, isRetryable, errorMessage } =
      executionResult;
    const updated = await runDbOperation(
      () =>
        prisma.evaluation.updateMany({
          where: {
            submissionId: submission.submissionId,
            status: 'PROCESSING',
            attemptToken,
          },
          data: {
            status: 'FAILED',
            attemptToken: null,
            leaseExpiresAt: null,
            failureCategory,
            isRetryable,
            errorMessage,
          },
        }),
      'Failed to persist evaluation failure.',
    );

    if (updated.count === 0) {
      return {
        status: 'STALE_ATTEMPT_FENCED',
        submissionId: submission.submissionId,
        guestId: submission.guestId,
      };
    }

    return {
      status: 'FAILED',
      submissionId: submission.submissionId,
      guestId: submission.guestId,
      alreadyFailed: false,
      failureCategory,
      isRetryable,
      errorMessage,
    };
  }

  async evaluateRoundSubmissions(
    request: JudgeEvaluationRequest,
    deps: EvaluationExecutionDeps,
  ): Promise<EvaluateRoundSubmissionsOutcome> {
    const modelId = deps.drawingJudge.modelId?.trim();
    const rubricVersion = deps.drawingJudge.rubricVersion?.trim();
    if (!modelId || !rubricVersion) {
      throw new AppError(
        500,
        'INTERNAL_ERROR',
        'Configured DrawingJudge must expose modelId and rubricVersion.',
      );
    }

    const ensured = await this.ensureRoundEvaluations(
      {
        roomId: request.roomId,
        matchId: request.matchId,
        roundId: request.roundId,
        modelId,
        rubricVersion,
      },
      { prisma: deps.prisma, now: deps.now },
    );

    const evalBySubmissionId = new Map(
      ensured.evaluations.map((e) => [e.submissionId, e]),
    );

    const executeOne = async (
      submission: JudgeEvaluationRequest['submissions'][number],
    ): Promise<EvaluateSingleSubmissionOutcome> => {
      const existing = evalBySubmissionId.get(submission.submissionId);
      if (existing && existing.status === 'SUCCEEDED') {
        return snapshotToPersistedOutcome(existing, submission.guestId);
      }
      if (existing && existing.status === 'FAILED') {
        const nextRetryAt = deps.enableAutomaticRetries
          ? getNextAutomaticRetryAt({
              failureCategory:
                (existing.failureCategory as JudgeFailureCategory | null) ??
                null,
              isRetryable: existing.isRetryable,
              attempts: existing.attempts,
              lastAttemptAt: existing.lastAttemptAt,
            })
          : null;
        if (!nextRetryAt) {
          return snapshotToPersistedOutcome(existing, submission.guestId);
        }
      }

      return this.evaluateSubmissionAttempt(
        {
          roomId: request.roomId,
          matchId: request.matchId,
          roundId: request.roundId,
          targetWord: request.targetWord,
          difficulty: request.difficulty,
          modelId,
          rubricVersion,
          submission,
        },
        deps,
      );
    };

    const [firstSub, secondSub] = request.submissions;
    const settled = await Promise.allSettled([
      executeOne(firstSub),
      executeOne(secondSub),
    ]);

    const mapSettled = (
      res: PromiseSettledResult<EvaluateSingleSubmissionOutcome>,
      submission: JudgeEvaluationRequest['submissions'][number],
    ): RoundSubmissionOutcome => {
      if (res.status === 'fulfilled') {
        return res.value;
      }
      if (res.reason instanceof EvaluationPersistenceError) {
        return {
          status: 'PERSISTENCE_ERROR',
          submissionId: submission.submissionId,
          guestId: submission.guestId,
          errorMessage: res.reason.message,
        };
      }
      return {
        status: 'INTERNAL_ERROR',
        submissionId: submission.submissionId,
        guestId: submission.guestId,
        errorMessage: 'Unexpected internal evaluation error.',
      };
    };

    return {
      roundId: request.roundId,
      matchId: request.matchId,
      modelId,
      rubricVersion,
      results: [
        mapSettled(settled[0], firstSub),
        mapSettled(settled[1], secondSub),
      ],
    };
  }

  /**
   * Reconstructs `EvaluationResultInput` strictly from persisted PostgreSQL
   * `Evaluation` records when both round participants have `SUCCEEDED`.
   * Returns `null` if either evaluation is not yet `SUCCEEDED`.
   */
  async readRoundResultInputIfReady(
    params: ReadRoundResultInputParams,
    deps: EvaluationServiceDeps = {},
  ): Promise<EvaluationResultInput | null> {
    const prisma = deps.prisma ?? getPrismaClient();

    const round = await runDbOperation(
      () =>
        prisma.round.findUnique({
          where: { id: params.roundId },
          include: {
            match: true,
            submissions: {
              include: {
                evaluation: true,
              },
            },
          },
        }),
      'Failed to read persisted round evaluations.',
    );

    if (
      !round ||
      (params.matchId !== undefined && round.matchId !== params.matchId) ||
      round.match.roomId !== params.roomId
    ) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Round not found for this room and match.',
      );
    }

    if (round.status !== 'ENDED') {
      throw new AppError(
        409,
        'CONFLICT',
        `Cannot read round evaluations when round is in state ${round.status}.`,
      );
    }

    if (round.match.playerOneGuestId === round.match.playerTwoGuestId) {
      throw new AppError(
        409,
        'CONFLICT',
        'Match participants must be two distinct players.',
      );
    }

    const p1Subs = round.submissions.filter(
      (s) =>
        s.roundId === round.id && s.guestId === round.match.playerOneGuestId,
    );
    const p2Subs = round.submissions.filter(
      (s) =>
        s.roundId === round.id && s.guestId === round.match.playerTwoGuestId,
    );

    if (
      round.submissions.length !== 2 ||
      p1Subs.length !== 1 ||
      p2Subs.length !== 1
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'Exactly one submission per match participant is required for result handoff.',
      );
    }

    const p1Sub = p1Subs[0]!;
    const p2Sub = p2Subs[0]!;
    const p1Eval = p1Sub.evaluation;
    const p2Eval = p2Sub.evaluation;

    if (
      !p1Eval ||
      !p2Eval ||
      p1Eval.status !== 'SUCCEEDED' ||
      p2Eval.status !== 'SUCCEEDED'
    ) {
      return null;
    }

    if (
      p1Eval.modelId !== p2Eval.modelId ||
      p1Eval.rubricVersion !== p2Eval.rubricVersion
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'Round evaluations have inconsistent modelId or rubricVersion.',
      );
    }

    const reconstructScore = (
      submissionId: string,
      guestId: string,
      evalRow: typeof p1Eval,
    ): PlayerEvaluationScoreInput => {
      if (evalRow.totalScore === null) {
        throw new AppError(
          409,
          'CONFLICT',
          'Persisted SUCCEEDED evaluation is missing totalScore.',
        );
      }

      const breakdownFields = [
        evalRow.recognizabilityScore,
        evalRow.keyFeaturesScore,
        evalRow.relevanceScore,
        evalRow.completenessScore,
      ];
      const nonNullCount = breakdownFields.filter((v) => v !== null).length;

      if (nonNullCount > 0 && nonNullCount < 4) {
        throw new AppError(
          409,
          'CONFLICT',
          'Incomplete persisted evaluation breakdown data.',
        );
      }

      if (nonNullCount === 4) {
        const computedSum =
          evalRow.recognizabilityScore! +
          evalRow.keyFeaturesScore! +
          evalRow.relevanceScore! +
          evalRow.completenessScore!;
        if (computedSum !== evalRow.totalScore) {
          throw new AppError(
            409,
            'CONFLICT',
            'Persisted evaluation breakdown does not sum to totalScore.',
          );
        }
      }

      return playerEvaluationScoreInputSchema.parse({
        submissionId,
        guestId,
        totalScore: evalRow.totalScore,
        ...(nonNullCount === 4
          ? {
              breakdown: {
                recognizabilityScore: evalRow.recognizabilityScore!,
                keyFeaturesScore: evalRow.keyFeaturesScore!,
                relevanceScore: evalRow.relevanceScore!,
                completenessScore: evalRow.completenessScore!,
              },
            }
          : {}),
      });
    };

    return evaluationResultInputSchema.parse({
      roomId: params.roomId,
      matchId: params.matchId,
      roundId: params.roundId,
      modelId: p1Eval.modelId,
      rubricVersion: p1Eval.rubricVersion,
      scores: [
        reconstructScore(p1Sub.id, p1Sub.guestId, p1Eval),
        reconstructScore(p2Sub.id, p2Sub.guestId, p2Eval),
      ],
    });
  }

  /**
   * Authorizes and executes a single controlled manual retry batch for a
   * player's own `FAILED` evaluation without resetting cumulative `attempts`.
   */
  async retrySubmissionManually(
    guest: GuestIdentity,
    params: ManualRetryParams,
    deps: ManualRetryDeps,
  ): Promise<EvaluateSingleSubmissionOutcome> {
    const prisma = (deps.prisma ??
      getPrismaClient()) as ManualRetryPrismaClient;
    await authorizeRoomMember(prisma, guest, params.roomId);

    const modelId = deps.drawingJudge.modelId?.trim();
    const rubricVersion = deps.drawingJudge.rubricVersion?.trim();
    if (!modelId || !rubricVersion) {
      throw new AppError(
        500,
        'INTERNAL_ERROR',
        'Configured DrawingJudge must expose modelId and rubricVersion.',
      );
    }

    const round = await runDbOperation(
      () =>
        prisma.round.findUnique({
          where: { id: params.roundId },
          include: {
            match: {
              include: {
                room: true,
              },
            },
            submissions: {
              include: {
                evaluation: true,
              },
            },
          },
        }),
      'Failed to load evaluation for manual retry.',
    );

    if (
      !round ||
      (params.matchId !== undefined && round.matchId !== params.matchId) ||
      round.match.roomId !== params.roomId
    ) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Round not found for this room and match.',
      );
    }

    if (round.status !== 'ENDED' || round.match.status !== 'EVALUATING') {
      throw new AppError(
        409,
        'CONFLICT',
        'Manual evaluation retry is only allowed while the match is evaluating an ended round.',
      );
    }

    const submission = round.submissions.find(
      (s) => s.id === params.submissionId,
    );
    if (!submission) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Submission not found for this round.',
      );
    }

    if (submission.guestId !== guest.guestId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Players may only retry their own drawing evaluation.',
      );
    }

    const evalRow = submission.evaluation;
    if (!evalRow) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Evaluation record not found for this submission.',
      );
    }

    assertConsistentEvaluationConfig(evalRow, modelId, rubricVersion);

    if (evalRow.status === 'SUCCEEDED') {
      throw new AppError(
        409,
        'CONFLICT',
        'Cannot manually retry an evaluation that has already succeeded.',
      );
    }

    if (evalRow.status === 'PROCESSING') {
      throw new AppError(409, 'CONFLICT', 'Evaluation is already in progress.');
    }

    if (evalRow.status !== 'FAILED') {
      throw new AppError(
        409,
        'CONFLICT',
        'Manual retry is only allowed for failed evaluations.',
      );
    }

    if (evalRow.manualRetryBatchesUsed >= 1) {
      throw new AppError(
        409,
        'CONFLICT',
        'Manual retry limit has already been used for this submission.',
      );
    }

    const availability =
      deps.providerAvailability ?? defaultProviderAvailabilityTracker;
    const availabilityStatus = availability.getStatus(
      deps.now ? deps.now() : new Date(),
    );
    if (!availabilityStatus.available) {
      throw new AppError(
        503,
        'SERVICE_UNAVAILABLE',
        availabilityStatus.message ??
          'AI judging is temporarily unavailable. Please try again shortly.',
      );
    }

    return this.executeSingleSubmissionAttempt(
      {
        roomId: params.roomId,
        matchId: round.matchId,
        roundId: params.roundId,
        targetWord: round.targetWord,
        difficulty: round.match.room.difficulty,
        modelId,
        rubricVersion,
        submission: {
          submissionId: submission.id,
          guestId: submission.guestId,
          isBlank: submission.isBlank,
          imagePath: submission.imagePath,
        },
      },
      {
        ...deps,
        prisma,
        claimMode: 'manual_retry',
        enableAutomaticRetries: false,
      },
    );
  }

  /**
   * Builds a sanitized, provider-independent public evaluation status snapshot
   * for both players in a revealed round.
   */
  async getPublicRoundEvaluationStatus(
    params: ReadRoundResultInputParams,
    deps: EvaluationServiceDeps & {
      readonly providerAvailability?: ProviderAvailabilityTracker;
    } = {},
  ): Promise<RoundEvaluationStatusPayload | null> {
    const prisma = deps.prisma ?? getPrismaClient();
    const now = deps.now ? deps.now() : new Date();
    const availability =
      deps.providerAvailability ?? defaultProviderAvailabilityTracker;
    const providerStatus = availability.getStatus(now);

    const round = await runDbOperation(
      () =>
        prisma.round.findUnique({
          where: { id: params.roundId },
          include: {
            match: true,
            submissions: {
              include: { evaluation: true },
            },
          },
        }),
      'Failed to load round evaluation status.',
    );

    if (
      !round ||
      !round.match ||
      round.matchId !== params.matchId ||
      round.match.roomId !== params.roomId
    ) {
      return null;
    }

    const p1Sub = round.submissions.find(
      (s) => s.guestId === round.match.playerOneGuestId,
    );
    const p2Sub = round.submissions.find(
      (s) => s.guestId === round.match.playerTwoGuestId,
    );
    if (!p1Sub || !p2Sub || round.submissions.length !== 2) {
      return null;
    }

    const mapSubmission = (
      sub: typeof p1Sub,
    ): PublicSubmissionEvaluationState => {
      const evalRow = sub.evaluation;
      if (!evalRow || evalRow.status === 'PENDING') {
        return {
          submissionId: sub.id,
          guestId: sub.guestId,
          status: 'PENDING',
          manualRetryAvailable: false,
          manualRetryUsed: false,
          retryExhausted: false,
          nextAutomaticRetryAt: null,
          failureReason: null,
          message: 'Waiting for the Art Master to begin judging…',
        };
      }

      if (evalRow.status === 'PROCESSING') {
        return {
          submissionId: sub.id,
          guestId: sub.guestId,
          status: 'PROCESSING',
          manualRetryAvailable: false,
          manualRetryUsed: evalRow.manualRetryBatchesUsed >= 1,
          retryExhausted: false,
          nextAutomaticRetryAt: null,
          failureReason: null,
          message: 'The Art Master is judging this drawing…',
        };
      }

      if (evalRow.status === 'SUCCEEDED') {
        return {
          submissionId: sub.id,
          guestId: sub.guestId,
          status: 'SUCCEEDED',
          manualRetryAvailable: false,
          manualRetryUsed: evalRow.manualRetryBatchesUsed >= 1,
          retryExhausted: false,
          nextAutomaticRetryAt: null,
          failureReason: null,
          message: 'Judging complete.',
        };
      }

      const category =
        (evalRow.failureCategory as JudgeFailureCategory | null) ?? null;
      const nextRetryAt = getNextAutomaticRetryAt({
        failureCategory: category,
        isRetryable: evalRow.isRetryable,
        attempts: evalRow.attempts,
        lastAttemptAt: evalRow.lastAttemptAt,
      });
      const manualRetryUsed = evalRow.manualRetryBatchesUsed >= 1;
      const manualRetryAvailable = !manualRetryUsed && providerStatus.available;
      const retryExhausted = manualRetryUsed && nextRetryAt === null;
      const { reason, message } = mapFailureCategoryToPublic(
        category,
        nextRetryAt !== null,
        manualRetryAvailable,
      );

      return {
        submissionId: sub.id,
        guestId: sub.guestId,
        status: 'FAILED',
        manualRetryAvailable,
        manualRetryUsed,
        retryExhausted,
        nextAutomaticRetryAt: nextRetryAt ? nextRetryAt.toISOString() : null,
        failureReason: reason,
        message,
      };
    };

    const s1 = mapSubmission(p1Sub);
    const s2 = mapSubmission(p2Sub);
    const states = [s1, s2];

    let overallStatus: RoundEvaluationStatusPayload['overallStatus'];
    if (states.every((s) => s.status === 'SUCCEEDED')) {
      overallStatus = 'SUCCEEDED';
    } else if (states.some((s) => s.status === 'PROCESSING')) {
      overallStatus = 'PROCESSING';
    } else if (
      states.some((s) => s.status === 'FAILED') &&
      states.some((s) => s.status === 'SUCCEEDED')
    ) {
      overallStatus = 'PARTIAL_FAILURE';
    } else if (states.some((s) => s.status === 'FAILED')) {
      overallStatus = 'FAILED';
    } else {
      overallStatus = 'PENDING';
    }

    return roundEvaluationStatusPayloadSchema.parse({
      roomId: params.roomId,
      matchId: params.matchId,
      roundId: params.roundId,
      overallStatus,
      providerAvailable: providerStatus.available,
      providerRetryAfterAt: providerStatus.retryAfterAt,
      providerMessage: providerStatus.message,
      submissions: [s1, s2],
      updatedAt: now.toISOString(),
    });
  }
}

function mapFailureCategoryToPublic(
  category: JudgeFailureCategory | null,
  hasAutomaticRetryPending: boolean,
  manualRetryAvailable: boolean,
): { reason: EvaluationFailureReason; message: string } {
  const suffix = hasAutomaticRetryPending
    ? ' Retrying automatically…'
    : manualRetryAvailable
      ? ' You can retry judging this drawing.'
      : ' Your drawing is saved while judging availability is checked.';

  switch (category) {
    case 'QUOTA_EXHAUSTED':
      return {
        reason: 'QUOTA_EXHAUSTED',
        message: `AI judging quota has been reached.${suffix}`,
      };
    case 'RATE_LIMITED':
      return {
        reason: 'RATE_LIMITED',
        message: `AI judging is busy right now.${suffix}`,
      };
    case 'PROVIDER_UNAVAILABLE':
      return {
        reason: 'TEMPORARY_UNAVAILABLE',
        message: `AI judging is temporarily unavailable.${suffix}`,
      };
    case 'TIMEOUT':
    case 'NETWORK_FAILURE':
      return {
        reason: 'TIMEOUT_OR_NETWORK',
        message: `Connection to the AI judge timed out.${suffix}`,
      };
    case 'PARSE_FAILURE':
    case 'INCOMPLETE_RESPONSE':
    case 'SCHEMA_VALIDATION_FAILURE':
    case 'SCORE_VALIDATION_FAILURE':
    case 'INVALID_RESPONSE':
      return {
        reason: 'INVALID_OUTPUT',
        message: `The AI judge returned an unreadable response.${suffix}`,
      };
    case 'PROVIDER_REFUSAL':
    case 'AUTH_FAILURE':
      return {
        reason: 'NON_RETRYABLE',
        message: `AI judging could not complete for this drawing.${suffix}`,
      };
    default:
      return {
        reason: 'UNKNOWN',
        message: `AI judging could not complete.${suffix}`,
      };
  }
}

export const defaultEvaluationService = new EvaluationService();
