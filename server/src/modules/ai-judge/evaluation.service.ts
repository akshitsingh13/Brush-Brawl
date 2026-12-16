import { randomUUID } from 'node:crypto';
import { getPrismaClient } from '../../database/prisma.js';
import type {
  EvaluationStatus,
  PrismaClient,
} from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { EVALUATION_LEASE_DURATION_MS } from './judge.contract.js';

const MAX_EVALUATION_LEASE_DURATION_MS = 300_000;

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
  readonly totalScore: number | null;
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

export interface ClaimEvaluationAttemptParams {
  readonly submissionId: string;
  readonly leaseDurationMs?: number;
  readonly attemptToken?: string;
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
        | 'INCONSISTENT_STATE';
    };

export interface EvaluationServiceDeps {
  readonly prisma?: EvaluationPrismaClient;
  readonly now?: () => Date;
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
  totalScore: number | null;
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
    totalScore: row.totalScore,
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

/**
 * Coordinates durable per-submission evaluation lifecycle state in PostgreSQL.
 * M5.6C.2 provides idempotent Evaluation row creation and atomic lease claims
 * using short transactions without holding locks across external I/O.
 */
export class EvaluationService {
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

    return prisma.$transaction(async (tx) => {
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
    });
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

    return prisma.$transaction(async (tx) => {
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
    });
  }
}

export const defaultEvaluationService = new EvaluationService();
