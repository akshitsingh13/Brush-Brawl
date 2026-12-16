import { describe, expect, it, vi } from 'vitest';
import {
  EvaluationConcurrencyLimiter,
  EvaluationPersistenceError,
  EvaluationService,
} from '../dist/modules/ai-judge/evaluation.service.js';
import {
  EVALUATION_LEASE_DURATION_MS,
  type DrawingJudge,
} from '../dist/modules/ai-judge/judge.contract.js';
import { JudgeProviderError } from '../dist/modules/ai-judge/judge.schema.js';
import { AppError } from '../dist/middleware/errorHandler.js';
import { MatchResultService } from '../dist/modules/match/matchResult.service.js';
import { evaluateRevealedRoundWithJudge } from '../dist/modules/match/matchReveal.service.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';

/**
 * Unit & shared-state concurrency tests for M5.6C.2 & M5.6C.3 EvaluationService.
 * Note: actual PostgreSQL row-lock concurrent-claim verification remains for M5.6E.
 */

interface EvalRow {
  id: string;
  submissionId: string;
  modelId: string;
  rubricVersion: string;
  status: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED';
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
  evaluatedAt?: Date | null;
}

interface SubRow {
  id: string;
  roundId: string;
  guestId: string;
}

function createSharedPrismaHarness() {
  const rounds = new Map<
    string,
    {
      id: string;
      matchId: string;
      status: 'PENDING' | 'ACTIVE' | 'ENDED';
    }
  >();
  const matches = new Map<
    string,
    {
      id: string;
      roomId: string;
      status: string;
      playerOneGuestId: string;
      playerTwoGuestId: string;
    }
  >();
  const submissions: SubRow[] = [];
  const evaluations = new Map<string, EvalRow>();
  let evalSeq = 1;

  // Serialize transactions to mirror PostgreSQL row-level write locking on shared state.
  let txQueue = Promise.resolve();

  const prisma = {
    round: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const round = rounds.get(where.id);
        if (!round) return null;
        const match = matches.get(round.matchId)!;
        const roundSubs = submissions
          .filter((s) => s.roundId === round.id || s.roundId === 'wrong_round')
          .map((s) => ({
            ...s,
            evaluation: evaluations.get(s.id) ?? null,
          }));
        return {
          ...round,
          match: { ...match },
          submissions: roundSubs,
        };
      }),
    },
    evaluation: {
      createMany: vi.fn(
        async ({
          data,
          skipDuplicates,
        }: {
          data: Array<{
            submissionId: string;
            modelId: string;
            rubricVersion: string;
            status: 'PENDING';
            attempts: number;
          }>;
          skipDuplicates?: boolean;
        }) => {
          let count = 0;
          for (const item of data) {
            if (evaluations.has(item.submissionId)) {
              if (skipDuplicates) continue;
              throw new Error('Unique constraint failed on submissionId');
            }
            evaluations.set(item.submissionId, {
              id: `eval_${evalSeq++}`,
              submissionId: item.submissionId,
              modelId: item.modelId,
              rubricVersion: item.rubricVersion,
              status: item.status,
              attempts: item.attempts,
              attemptToken: null,
              processingStartedAt: null,
              leaseExpiresAt: null,
              lastAttemptAt: null,
              totalScore: null,
            });
            count++;
          }
          return { count };
        },
      ),
      findMany: vi.fn(
        async ({ where }: { where: { submissionId: { in: string[] } } }) => {
          return where.submissionId.in
            .map((id) => evaluations.get(id))
            .filter((row): row is EvalRow => Boolean(row))
            .map((row) => ({ ...row }));
        },
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { submissionId: string } }) => {
          const row = evaluations.get(where.submissionId);
          return row ? { ...row } : null;
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: {
            submissionId: string;
            status?: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED';
            attemptToken?: string;
            OR?: Array<
              | { status: 'PENDING' }
              | { status: 'PROCESSING'; leaseExpiresAt: { lte: Date } }
            >;
          };
          data: Record<string, unknown>;
        }) => {
          const row = evaluations.get(where.submissionId);
          if (!row) return { count: 0 };

          if (where.status !== undefined && row.status !== where.status) {
            return { count: 0 };
          }
          if (
            where.attemptToken !== undefined &&
            row.attemptToken !== where.attemptToken
          ) {
            return { count: 0 };
          }

          const matchesOr =
            !where.OR ||
            where.OR.some((cond) => {
              if (cond.status === 'PENDING') {
                return row.status === 'PENDING';
              }
              if (cond.status === 'PROCESSING') {
                return (
                  row.status === 'PROCESSING' &&
                  row.leaseExpiresAt !== null &&
                  row.leaseExpiresAt.getTime() <=
                    cond.leaseExpiresAt.lte.getTime()
                );
              }
              return false;
            });

          if (!matchesOr) {
            return { count: 0 };
          }

          for (const [key, val] of Object.entries(data)) {
            if (
              key === 'attempts' &&
              val &&
              typeof val === 'object' &&
              'increment' in val
            ) {
              row.attempts += (val as { increment: number }).increment;
            } else {
              (row as unknown as Record<string, unknown>)[key] = val;
            }
          }
          return { count: 1 };
        },
      ),
    },
    $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) => {
      const prev = txQueue;
      let release!: () => void;
      txQueue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;
      try {
        return await cb(prisma);
      } finally {
        release();
      }
    }),
  };

  return {
    prisma,
    evaluations,
    seedEndedEvaluatingRound: (opts?: {
      roundStatus?: 'PENDING' | 'ACTIVE' | 'ENDED';
      matchStatus?: string;
      subs?: SubRow[];
    }) => {
      matches.set('match_1', {
        id: 'match_1',
        roomId: 'room_1',
        status: opts?.matchStatus ?? 'EVALUATING',
        playerOneGuestId: 'guest_1',
        playerTwoGuestId: 'guest_2',
      });
      rounds.set('round_1', {
        id: 'round_1',
        matchId: 'match_1',
        status: opts?.roundStatus ?? 'ENDED',
      });
      submissions.length = 0;
      submissions.push(
        ...(opts?.subs ?? [
          { id: 'sub_1', roundId: 'round_1', guestId: 'guest_1' },
          { id: 'sub_2', roundId: 'round_1', guestId: 'guest_2' },
        ]),
      );
    },
  };
}

describe('M5.6C.2 EvaluationService — Row Creation & Atomic Claims', () => {
  it('creates PENDING evaluation rows idempotently with pinned modelId and rubricVersion', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const service = new EvaluationService();

    const first = await service.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        rubricVersion: 'v1',
      },
      { prisma: harness.prisma as never },
    );

    expect(first.evaluations).toHaveLength(2);
    expect(first.evaluations[0]).toMatchObject({
      submissionId: 'sub_1',
      modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      rubricVersion: 'v1',
      status: 'PENDING',
      attempts: 0,
    });
    expect(first.evaluations[1]).toMatchObject({
      submissionId: 'sub_2',
      modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      rubricVersion: 'v1',
      status: 'PENDING',
      attempts: 0,
    });

    // Repeat call is idempotent and does not duplicate or reset rows
    const second = await service.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        rubricVersion: 'v1',
      },
      { prisma: harness.prisma as never },
    );
    expect(second.evaluations[0].id).toBe(first.evaluations[0].id);
    expect(second.evaluations[1].id).toBe(first.evaluations[1].id);
  });

  it('preserves existing Evaluation rows and rejects modelId or rubricVersion mismatches with 409', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    harness.evaluations.set('sub_1', {
      id: 'eval_existing_1',
      submissionId: 'sub_1',
      modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      rubricVersion: 'v1',
      status: 'SUCCEEDED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: 88,
    });

    const service = new EvaluationService();

    // Matching config succeeds and preserves existing SUCCEEDED row while creating sub_2
    const ok = await service.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        rubricVersion: 'v1',
      },
      { prisma: harness.prisma as never },
    );
    expect(ok.evaluations[0].status).toBe('SUCCEEDED');
    expect(ok.evaluations[0].totalScore).toBe(88);
    expect(ok.evaluations[1].status).toBe('PENDING');

    // Different modelId -> 409 CONFLICT, never overwrites
    await expect(
      service.ensureRoundEvaluations(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          modelId: 'other/model',
          rubricVersion: 'v1',
        },
        { prisma: harness.prisma as never },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Different rubricVersion -> 409 CONFLICT, never overwrites
    await expect(
      service.ensureRoundEvaluations(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
          rubricVersion: 'v2',
        },
        { prisma: harness.prisma as never },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('rejects missing submissions, duplicate guest submissions, unexpected guest ownership, and invalid round/match state', async () => {
    const harness = createSharedPrismaHarness();
    const service = new EvaluationService();
    const baseParams = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      rubricVersion: 'v1',
    };

    // Missing second submission
    harness.seedEndedEvaluatingRound({
      subs: [{ id: 'sub_1', roundId: 'round_1', guestId: 'guest_1' }],
    });
    await expect(
      service.ensureRoundEvaluations(baseParams, {
        prisma: harness.prisma as never,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Unexpected guest submission
    harness.seedEndedEvaluatingRound({
      subs: [
        { id: 'sub_1', roundId: 'round_1', guestId: 'guest_1' },
        { id: 'sub_x', roundId: 'round_1', guestId: 'outsider' },
      ],
    });
    await expect(
      service.ensureRoundEvaluations(baseParams, {
        prisma: harness.prisma as never,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Round not ENDED
    harness.seedEndedEvaluatingRound({ roundStatus: 'ACTIVE' });
    await expect(
      service.ensureRoundEvaluations(baseParams, {
        prisma: harness.prisma as never,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Match not EVALUATING
    harness.seedEndedEvaluatingRound({ matchStatus: 'ROUND_RESULT' });
    await expect(
      service.ensureRoundEvaluations(baseParams, {
        prisma: harness.prisma as never,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('allows only one simultaneous claim from two independent EvaluationService instances sharing DB state', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const serviceA = new EvaluationService();
    const serviceB = new EvaluationService();
    const fixedNow = new Date('2026-12-17T01:00:00.000Z');

    await serviceA.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        rubricVersion: 'v1',
      },
      { prisma: harness.prisma as never },
    );

    const [claimA, claimB] = await Promise.all([
      serviceA.claimEvaluationAttempt(
        { submissionId: 'sub_1' },
        { prisma: harness.prisma as never, now: () => fixedNow },
      ),
      serviceB.claimEvaluationAttempt(
        { submissionId: 'sub_1' },
        { prisma: harness.prisma as never, now: () => fixedNow },
      ),
    ]);

    const winners = [claimA, claimB].filter((c) => c.claimed);
    const losers = [claimA, claimB].filter((c) => !c.claimed);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(winners[0]).toMatchObject({
      claimed: true,
      attempts: 1,
      processingStartedAt: fixedNow,
      leaseExpiresAt: new Date(
        fixedNow.getTime() + EVALUATION_LEASE_DURATION_MS,
      ),
    });
    expect(losers[0]).toEqual({
      claimed: false,
      reason: 'ACTIVE_LEASE',
    });
  });

  it('rejects active leases and reclaims expired leases with incremented attempts and a fresh attemptToken', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const service = new EvaluationService();
    const t0 = new Date('2026-12-17T01:00:00.000Z');

    await service.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        rubricVersion: 'v1',
      },
      { prisma: harness.prisma as never },
    );

    const firstClaim = await service.claimEvaluationAttempt(
      { submissionId: 'sub_1', leaseDurationMs: 10_000 },
      { prisma: harness.prisma as never, now: () => t0 },
    );
    expect(firstClaim.claimed).toBe(true);
    if (!firstClaim.claimed) throw new Error('Expected first claim to succeed');

    // Before expiry -> ACTIVE_LEASE
    const tBeforeExpiry = new Date(t0.getTime() + 9_999);
    const activeCheck = await service.claimEvaluationAttempt(
      { submissionId: 'sub_1', leaseDurationMs: 10_000 },
      { prisma: harness.prisma as never, now: () => tBeforeExpiry },
    );
    expect(activeCheck).toEqual({ claimed: false, reason: 'ACTIVE_LEASE' });

    // At/after expiry -> reclaimed with attempts=2 and new attemptToken
    const tAtExpiry = new Date(t0.getTime() + 10_000);
    const reclaimed = await service.claimEvaluationAttempt(
      { submissionId: 'sub_1', leaseDurationMs: 10_000 },
      { prisma: harness.prisma as never, now: () => tAtExpiry },
    );
    expect(reclaimed.claimed).toBe(true);
    if (!reclaimed.claimed) throw new Error('Expected reclaim to succeed');
    expect(reclaimed.attempts).toBe(2);
    expect(reclaimed.attemptToken).not.toBe(firstClaim.attemptToken);
  });

  it('treats malformed PROCESSING state without leaseExpiresAt as INCONSISTENT_STATE and never claims SUCCEEDED or FAILED rows', async () => {
    const harness = createSharedPrismaHarness();
    const service = new EvaluationService();

    // Malformed PROCESSING with null leaseExpiresAt
    harness.evaluations.set('sub_malformed', {
      id: 'eval_malformed',
      submissionId: 'sub_malformed',
      modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      rubricVersion: 'v1',
      status: 'PROCESSING',
      attempts: 1,
      attemptToken: 'tok_1',
      processingStartedAt: new Date(),
      leaseExpiresAt: null,
      lastAttemptAt: new Date(),
      totalScore: null,
    });
    expect(
      await service.claimEvaluationAttempt(
        { submissionId: 'sub_malformed' },
        { prisma: harness.prisma as never },
      ),
    ).toEqual({ claimed: false, reason: 'INCONSISTENT_STATE' });

    // SUCCEEDED cannot be claimed
    harness.evaluations.set('sub_done', {
      id: 'eval_done',
      submissionId: 'sub_done',
      modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      rubricVersion: 'v1',
      status: 'SUCCEEDED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: 90,
    });
    expect(
      await service.claimEvaluationAttempt(
        { submissionId: 'sub_done' },
        { prisma: harness.prisma as never },
      ),
    ).toEqual({ claimed: false, reason: 'ALREADY_SUCCEEDED' });

    // FAILED cannot be claimed by M5.6C.2
    harness.evaluations.set('sub_failed', {
      id: 'eval_failed',
      submissionId: 'sub_failed',
      modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      rubricVersion: 'v1',
      status: 'FAILED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: null,
    });
    expect(
      await service.claimEvaluationAttempt(
        { submissionId: 'sub_failed' },
        { prisma: harness.prisma as never },
      ),
    ).toEqual({ claimed: false, reason: 'ALREADY_FAILED' });

    // Missing row -> NOT_FOUND
    expect(
      await service.claimEvaluationAttempt(
        { submissionId: 'sub_missing' },
        { prisma: harness.prisma as never },
      ),
    ).toEqual({ claimed: false, reason: 'NOT_FOUND' });

    // Invalid leaseDurationMs -> 400 VALIDATION_ERROR
    await expect(
      service.claimEvaluationAttempt(
        { submissionId: 'sub_done', leaseDurationMs: 0 },
        { prisma: harness.prisma as never },
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
  });
});

describe('M5.6C.3 EvaluationService — Execution & Fenced Persistence', () => {
  const MODEL_ID = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
  const RUBRIC_VERSION = 'v1';

  function makeJudge(
    evaluateSubmissionImpl: DrawingJudge['evaluateSubmission'],
  ): DrawingJudge {
    return {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: evaluateSubmissionImpl,
      evaluateRound: vi.fn(),
    };
  }

  it('shares one semaphore across concurrent rounds and acquires it before claimEvaluationAttempt()', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    // Seed a second round on match_2
    const origFindUnique = harness.prisma.round.findUnique;
    harness.prisma.round.findUnique = vi.fn(
      async ({ where }: { where: { id: string } }) => {
        if (where.id === 'round_2') {
          return {
            id: 'round_2',
            matchId: 'match_2',
            status: 'ENDED',
            match: {
              id: 'match_2',
              roomId: 'room_2',
              status: 'EVALUATING',
              playerOneGuestId: 'guest_3',
              playerTwoGuestId: 'guest_4',
            },
            submissions: [
              {
                id: 'sub_3',
                roundId: 'round_2',
                guestId: 'guest_3',
                evaluation: harness.evaluations.get('sub_3') ?? null,
              },
              {
                id: 'sub_4',
                roundId: 'round_2',
                guestId: 'guest_4',
                evaluation: harness.evaluations.get('sub_4') ?? null,
              },
            ],
          };
        }
        return origFindUnique({ where });
      },
    );

    const service = new EvaluationService({ maxConcurrentEvaluations: 1 });
    let activeNow = 0;
    let maxObserved = 0;
    let clock = 1_000_000;
    const claimOrder: string[] = [];
    const origClaim = service.claimEvaluationAttempt.bind(service);
    vi.spyOn(service, 'claimEvaluationAttempt').mockImplementation(
      async (params, deps) => {
        claimOrder.push(`claim:${params.submissionId}`);
        return origClaim(params, deps);
      },
    );

    const judge = makeJudge(async (req) => {
      activeNow += 1;
      maxObserved = Math.max(maxObserved, activeNow);
      claimOrder.push(`judge:${req.submission.submissionId}`);
      await new Promise((r) => setTimeout(r, 15));
      clock += 100;
      activeNow -= 1;
      return {
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        score: {
          submissionId: req.submission.submissionId,
          guestId: req.submission.guestId,
          totalScore: 80,
          breakdown: {
            recognizabilityScore: 32,
            keyFeaturesScore: 24,
            relevanceScore: 12,
            completenessScore: 12,
          },
        },
      };
    });

    const [r1, r2] = await Promise.all([
      service.evaluateRoundSubmissions(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          targetWord: 'cat',
          difficulty: 'easy',
          submissions: [
            {
              submissionId: 'sub_1',
              guestId: 'guest_1',
              isBlank: false,
              imagePath: 'p1',
            },
            {
              submissionId: 'sub_2',
              guestId: 'guest_2',
              isBlank: false,
              imagePath: 'p2',
            },
          ],
        },
        {
          prisma: harness.prisma as never,
          drawingJudge: judge,
          now: () => new Date(clock),
        },
      ),
      service.evaluateRoundSubmissions(
        {
          roomId: 'room_2',
          matchId: 'match_2',
          roundId: 'round_2',
          targetWord: 'dog',
          difficulty: 'easy',
          submissions: [
            {
              submissionId: 'sub_3',
              guestId: 'guest_3',
              isBlank: false,
              imagePath: 'p3',
            },
            {
              submissionId: 'sub_4',
              guestId: 'guest_4',
              isBlank: false,
              imagePath: 'p4',
            },
          ],
        },
        {
          prisma: harness.prisma as never,
          drawingJudge: judge,
          now: () => new Date(clock),
        },
      ),
    ]);

    expect(maxObserved).toBe(1);
    // Semaphore acquired before claim: each claim is immediately followed by its judge call
    expect(claimOrder[0]).toMatch(/^claim:/);
    expect(claimOrder[1]).toBe(claimOrder[0]!.replace('claim:', 'judge:'));
    expect(r1.results[0].status).toBe('SUCCEEDED');
    expect(r1.results[1].status).toBe('SUCCEEDED');
    expect(r2.results[0].status).toBe('SUCCEEDED');
    expect(r2.results[1].status).toBe('SUCCEEDED');
  });

  it('releases semaphore on every non-claimed outcome and skips provider for ALREADY_SUCCEEDED and ALREADY_FAILED', async () => {
    const harness = createSharedPrismaHarness();
    const service = new EvaluationService({ maxConcurrentEvaluations: 1 });
    const evalSpy = vi.fn();
    const judge = makeJudge(evalSpy);

    harness.evaluations.set('sub_ok', {
      id: 'e_ok',
      submissionId: 'sub_ok',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'SUCCEEDED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: 77,
    });
    harness.evaluations.set('sub_fail', {
      id: 'e_fail',
      submissionId: 'sub_fail',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: null,
      failureCategory: 'RATE_LIMITED',
      isRetryable: true,
      errorMessage: 'Rate limited.',
    });
    harness.evaluations.set('sub_active', {
      id: 'e_active',
      submissionId: 'sub_active',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'PROCESSING',
      attempts: 1,
      attemptToken: 'tok_active',
      processingStartedAt: new Date('2026-12-17T01:00:00.000Z'),
      leaseExpiresAt: new Date('2026-12-17T01:05:00.000Z'),
      lastAttemptAt: new Date('2026-12-17T01:00:00.000Z'),
      totalScore: null,
    });

    const baseReq = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'cat',
      difficulty: 'easy' as const,
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
    };
    const deps = {
      prisma: harness.prisma as never,
      drawingJudge: judge,
      now: () => new Date('2026-12-17T01:01:00.000Z'),
    };

    const okOut = await service.evaluateSubmissionAttempt(
      {
        ...baseReq,
        submission: {
          submissionId: 'sub_ok',
          guestId: 'g1',
          isBlank: false,
          imagePath: 'p1',
        },
      },
      deps,
    );
    expect(okOut).toMatchObject({
      status: 'SUCCEEDED',
      alreadySucceeded: true,
      score: { totalScore: 77 },
    });

    const failOut = await service.evaluateSubmissionAttempt(
      {
        ...baseReq,
        submission: {
          submissionId: 'sub_fail',
          guestId: 'g2',
          isBlank: false,
          imagePath: 'p2',
        },
      },
      deps,
    );
    expect(failOut).toMatchObject({
      status: 'FAILED',
      alreadyFailed: true,
      failureCategory: 'RATE_LIMITED',
      isRetryable: true,
    });

    const activeOut = await service.evaluateSubmissionAttempt(
      {
        ...baseReq,
        submission: {
          submissionId: 'sub_active',
          guestId: 'g3',
          isBlank: false,
          imagePath: 'p3',
        },
      },
      deps,
    );
    expect(activeOut).toEqual({
      status: 'SKIPPED_ACTIVE_LEASE',
      submissionId: 'sub_active',
      guestId: 'g3',
    });

    const missingOut = await service.evaluateSubmissionAttempt(
      {
        ...baseReq,
        submission: {
          submissionId: 'sub_missing',
          guestId: 'g4',
          isBlank: false,
          imagePath: 'p4',
        },
      },
      deps,
    );
    expect(missingOut).toEqual({
      status: 'NOT_FOUND',
      submissionId: 'sub_missing',
      guestId: 'g4',
    });

    expect(evalSpy).not.toHaveBeenCalled();
  });

  it('persists blank submissions conditionally (status=PENDING) without calling judge and never overwrites PROCESSING', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const service = new EvaluationService();
    const evalSpy = vi.fn();
    const judge = makeJudge(evalSpy);

    await service.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
      },
      { prisma: harness.prisma as never },
    );

    const blankRes = await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: true,
          imagePath: null,
        },
      },
      { prisma: harness.prisma as never, drawingJudge: judge },
    );
    expect(blankRes).toMatchObject({
      status: 'SUCCEEDED',
      alreadySucceeded: false,
      score: { totalScore: 0 },
    });
    expect(evalSpy).not.toHaveBeenCalled();

    // If sub_2 is already PROCESSING, blank conditional update must NOT overwrite it
    harness.evaluations.get('sub_2')!.status = 'PROCESSING';
    harness.evaluations.get('sub_2')!.leaseExpiresAt = new Date(
      Date.now() + 30_000,
    );
    const blankOnProcessing = await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          isBlank: true,
          imagePath: null,
        },
      },
      { prisma: harness.prisma as never, drawingJudge: judge },
    );
    expect(blankOnProcessing).toEqual({
      status: 'SKIPPED_ACTIVE_LEASE',
      submissionId: 'sub_2',
      guestId: 'guest_2',
    });
    expect(harness.evaluations.get('sub_2')!.status).toBe('PROCESSING');
  });

  it('fences stale worker attemptToken when lease is reclaimed mid-flight', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const service = new EvaluationService();

    await service.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
      },
      { prisma: harness.prisma as never },
    );

    let clock = new Date('2026-12-17T01:00:00.000Z');
    let releaseWorkerA!: () => void;
    const workerAGate = new Promise<void>((resolve) => {
      releaseWorkerA = resolve;
    });

    const slowJudge = makeJudge(async (req) => {
      await workerAGate;
      return {
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        score: {
          submissionId: req.submission.submissionId,
          guestId: req.submission.guestId,
          totalScore: 10,
        },
      };
    });

    const workerAPromise = service.evaluateSubmissionAttempt(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: 'p1',
        },
      },
      {
        prisma: harness.prisma as never,
        drawingJudge: slowJudge,
        leaseDurationMs: 5_000,
        now: () => clock,
      },
    );

    // Wait for worker A to claim and enter judge
    await new Promise((r) => setTimeout(r, 10));

    // Advance clock past lease expiry and have worker B reclaim & succeed
    clock = new Date('2026-12-17T01:00:10.000Z');
    const fastJudge = makeJudge(async (req) => ({
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      score: {
        submissionId: req.submission.submissionId,
        guestId: req.submission.guestId,
        totalScore: 92,
      },
    }));

    const workerBResult = await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: 'p1',
        },
      },
      {
        prisma: harness.prisma as never,
        drawingJudge: fastJudge,
        leaseDurationMs: 5_000,
        now: () => clock,
      },
    );
    expect(workerBResult).toMatchObject({
      status: 'SUCCEEDED',
      score: { totalScore: 92 },
    });

    // Now worker A finishes late -> must be fenced and NOT overwrite 92 with 10
    releaseWorkerA();
    const workerAResult = await workerAPromise;
    expect(workerAResult).toEqual({
      status: 'STALE_ATTEMPT_FENCED',
      submissionId: 'sub_1',
      guestId: 'guest_1',
    });
    expect(harness.evaluations.get('sub_1')!.totalScore).toBe(92);
    expect(harness.evaluations.get('sub_1')!.status).toBe('SUCCEEDED');
  });

  it('classifies provider, invalid-output, AppError, and partial round failures without discarding the other player', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const service = new EvaluationService();

    const partialJudge = makeJudge(async (req) => {
      if (req.submission.guestId === 'guest_1') {
        return {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          score: {
            submissionId: req.submission.submissionId,
            guestId: 'guest_1',
            totalScore: 84,
          },
        };
      }
      throw new JudgeProviderError(
        429,
        'RATE_LIMITED',
        'RATE_LIMITED',
        'Rate limit exceeded.',
      );
    });

    const roundOutcome = await service.evaluateRoundSubmissions(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        submissions: [
          {
            submissionId: 'sub_1',
            guestId: 'guest_1',
            isBlank: false,
            imagePath: 'p1',
          },
          {
            submissionId: 'sub_2',
            guestId: 'guest_2',
            isBlank: false,
            imagePath: 'p2',
          },
        ],
      },
      { prisma: harness.prisma as never, drawingJudge: partialJudge },
    );

    expect(roundOutcome.results[0]).toMatchObject({
      status: 'SUCCEEDED',
      score: { totalScore: 84 },
    });
    expect(roundOutcome.results[1]).toMatchObject({
      status: 'FAILED',
      failureCategory: 'RATE_LIMITED',
      isRetryable: true,
    });
    expect(harness.evaluations.get('sub_1')!.status).toBe('SUCCEEDED');
    expect(harness.evaluations.get('sub_2')!.status).toBe('FAILED');

    // Invalid metadata & AppError classification on fresh submissions
    harness.evaluations.set('sub_meta', {
      id: 'e_meta',
      submissionId: 'sub_meta',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'PENDING',
      attempts: 0,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: null,
    });
    const badMetaJudge = makeJudge(async () => ({
      modelId: 'wrong/model',
      rubricVersion: RUBRIC_VERSION,
      score: { submissionId: 'sub_meta', guestId: 'g_meta', totalScore: 50 },
    }));
    const badMetaOut = await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_meta',
          guestId: 'g_meta',
          isBlank: false,
          imagePath: 'pm',
        },
      },
      { prisma: harness.prisma as never, drawingJudge: badMetaJudge },
    );
    expect(badMetaOut).toMatchObject({
      status: 'FAILED',
      failureCategory: 'INVALID_RESPONSE',
      isRetryable: false,
    });

    harness.evaluations.set('sub_app', {
      id: 'e_app',
      submissionId: 'sub_app',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'PENDING',
      attempts: 0,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: null,
    });
    const appErrJudge = makeJudge(async () => {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Drawing artifact could not be found.',
      );
    });
    const appErrOut = await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_app',
          guestId: 'g_app',
          isBlank: false,
          imagePath: 'pa',
        },
      },
      { prisma: harness.prisma as never, drawingJudge: appErrJudge },
    );
    expect(appErrOut).toMatchObject({
      status: 'FAILED',
      failureCategory: null,
      isRetryable: false,
      errorMessage: 'Drawing artifact could not be found.',
    });
  });

  it('throws EvaluationPersistenceError on DB failures without a second DB write, and separates PERSISTENCE_ERROR from INTERNAL_ERROR', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const service = new EvaluationService();

    const makePgError = () =>
      Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });

    // TX 1 failure
    harness.prisma.$transaction.mockRejectedValueOnce(makePgError());
    await expect(
      service.ensureRoundEvaluations(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
        },
        { prisma: harness.prisma as never },
      ),
    ).rejects.toBeInstanceOf(EvaluationPersistenceError);

    // TX 2 failure
    harness.prisma.$transaction.mockRejectedValueOnce(makePgError());
    await expect(
      service.claimEvaluationAttempt(
        { submissionId: 'sub_1' },
        { prisma: harness.prisma as never },
      ),
    ).rejects.toBeInstanceOf(EvaluationPersistenceError);

    // Blank persistence DB failure
    harness.prisma.evaluation.updateMany.mockRejectedValueOnce(makePgError());
    await expect(
      service.evaluateSubmissionAttempt(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          targetWord: 'cat',
          difficulty: 'easy',
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          submission: {
            submissionId: 'sub_1',
            guestId: 'guest_1',
            isBlank: true,
            imagePath: null,
          },
        },
        { prisma: harness.prisma as never, drawingJudge: makeJudge(vi.fn()) },
      ),
    ).rejects.toBeInstanceOf(EvaluationPersistenceError);

    // DB read failure (ALREADY_FAILED read)
    harness.evaluations.set('sub_rerr', {
      id: 'e_rerr',
      submissionId: 'sub_rerr',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: null,
    });
    harness.prisma.evaluation.findUnique
      .mockResolvedValueOnce({ ...harness.evaluations.get('sub_rerr')! }) // inside claim
      .mockRejectedValueOnce(makePgError()); // inside readPersistedOutcome
    await expect(
      service.evaluateSubmissionAttempt(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          targetWord: 'cat',
          difficulty: 'easy',
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          submission: {
            submissionId: 'sub_rerr',
            guestId: 'g_r',
            isBlank: false,
            imagePath: 'pr',
          },
        },
        { prisma: harness.prisma as never, drawingJudge: makeJudge(vi.fn()) },
      ),
    ).rejects.toBeInstanceOf(EvaluationPersistenceError);

    // TX 3 DB failure in Promise.allSettled: P1 succeeds, P2 fails TX 3 -> no second DB write, PERSISTENCE_ERROR
    harness.evaluations.clear();
    const updateCallsBefore =
      harness.prisma.evaluation.updateMany.mock.calls.length;
    const origUpdateMany =
      harness.prisma.evaluation.updateMany.getMockImplementation()!;
    harness.prisma.evaluation.updateMany.mockImplementation(async (args) => {
      if (
        args.where.submissionId === 'sub_2' &&
        args.where.status === 'PROCESSING'
      ) {
        throw makePgError();
      }
      return origUpdateMany(args);
    });

    const roundWithTx3Err = await service.evaluateRoundSubmissions(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        submissions: [
          {
            submissionId: 'sub_1',
            guestId: 'guest_1',
            isBlank: false,
            imagePath: 'p1',
          },
          {
            submissionId: 'sub_2',
            guestId: 'guest_2',
            isBlank: false,
            imagePath: 'p2',
          },
        ],
      },
      {
        prisma: harness.prisma as never,
        drawingJudge: makeJudge(async (req) => ({
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          score: {
            submissionId: req.submission.submissionId,
            guestId: req.submission.guestId,
            totalScore: 70,
          },
        })),
      },
    );

    expect(roundWithTx3Err.results[0]).toMatchObject({
      status: 'SUCCEEDED',
      score: { totalScore: 70 },
    });
    expect(roundWithTx3Err.results[1]).toMatchObject({
      status: 'PERSISTENCE_ERROR',
    });
    // sub_2 had 1 claim update + 1 failed TX 3 update (no second DB write to record TX 3 failure)
    const sub2Calls = harness.prisma.evaluation.updateMany.mock.calls
      .slice(updateCallsBefore)
      .filter((c) => c[0].where.submissionId === 'sub_2');
    expect(sub2Calls).toHaveLength(2);

    // Programming error (or PrismaClientValidationError) -> INTERNAL_ERROR, not PERSISTENCE_ERROR
    harness.evaluations.clear();
    harness.prisma.evaluation.updateMany.mockImplementation(origUpdateMany);
    const validationErr = Object.assign(new Error('bad prisma query'), {
      name: 'PrismaClientValidationError',
    });
    harness.prisma.evaluation.updateMany.mockImplementation(async (args) => {
      if (
        args.where.submissionId === 'sub_2' &&
        args.where.status === 'PROCESSING'
      ) {
        throw validationErr;
      }
      return origUpdateMany(args);
    });

    const roundWithInternalErr = await service.evaluateRoundSubmissions(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        submissions: [
          {
            submissionId: 'sub_1',
            guestId: 'guest_1',
            isBlank: false,
            imagePath: 'p1',
          },
          {
            submissionId: 'sub_2',
            guestId: 'guest_2',
            isBlank: false,
            imagePath: 'p2',
          },
        ],
      },
      {
        prisma: harness.prisma as never,
        drawingJudge: makeJudge(async (req) => ({
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          score: {
            submissionId: req.submission.submissionId,
            guestId: req.submission.guestId,
            totalScore: 75,
          },
        })),
      },
    );

    expect(roundWithInternalErr.results[0]).toMatchObject({
      status: 'SUCCEEDED',
      score: { totalScore: 75 },
    });
    expect(roundWithInternalErr.results[1]).toMatchObject({
      status: 'INTERNAL_ERROR',
    });
  });

  it('prevents microtask permit overcommit and preserves FIFO order in EvaluationConcurrencyLimiter', async () => {
    const limiter = new EvaluationConcurrencyLimiter(1);
    const order: number[] = [];

    const release1 = await limiter.acquire();
    order.push(1);
    expect(limiter.getActiveCount()).toBe(1);

    // Queue waiter #2
    const p2 = limiter.acquire().then((release2) => {
      order.push(2);
      expect(limiter.getActiveCount()).toBe(1);
      return release2;
    });

    // Release #1 and immediately request #3 before #2's microtask runs
    release1();
    release1(); // idempotent double-release must be a no-op
    expect(limiter.getActiveCount()).toBe(1);

    const p3 = limiter.acquire().then((release3) => {
      order.push(3);
      expect(limiter.getActiveCount()).toBe(1);
      return release3;
    });

    const release2 = await p2;
    expect(order).toEqual([1, 2]);
    release2();

    const release3 = await p3;
    expect(order).toEqual([1, 2, 3]);
    release3();
    expect(limiter.getActiveCount()).toBe(0);
  });

  it('fences stale worker JudgeProviderError after lease reclamation without overwriting Worker B', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const service = new EvaluationService();

    await service.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
      },
      { prisma: harness.prisma as never },
    );

    let clock = new Date('2026-12-17T01:00:00.000Z');
    let rejectWorkerA!: () => void;
    const workerAGate = new Promise<never>((_, reject) => {
      rejectWorkerA = () =>
        reject(
          new JudgeProviderError(
            504,
            'INTERNAL_ERROR',
            'TIMEOUT',
            'Timed out.',
          ),
        );
    });

    const failingSlowJudge = makeJudge(async () => workerAGate);
    const workerAPromise = service.evaluateSubmissionAttempt(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: 'p1',
        },
      },
      {
        prisma: harness.prisma as never,
        drawingJudge: failingSlowJudge,
        leaseDurationMs: 5_000,
        now: () => clock,
      },
    );

    await new Promise((r) => setTimeout(r, 10));

    // Lease expires and Worker B reclaims (remains PROCESSING with new token)
    clock = new Date('2026-12-17T01:00:10.000Z');
    const reclaimB = await service.claimEvaluationAttempt(
      { submissionId: 'sub_1', leaseDurationMs: 5_000 },
      { prisma: harness.prisma as never, now: () => clock },
    );
    expect(reclaimB.claimed).toBe(true);
    if (!reclaimB.claimed) throw new Error('Expected Worker B reclaim');

    // Worker A receives JudgeProviderError -> fenced, does not overwrite Worker B's PROCESSING/token
    rejectWorkerA();
    const workerAResult = await workerAPromise;
    expect(workerAResult).toEqual({
      status: 'STALE_ATTEMPT_FENCED',
      submissionId: 'sub_1',
      guestId: 'guest_1',
    });

    const currentRow = harness.evaluations.get('sub_1')!;
    expect(currentRow.status).toBe('PROCESSING');
    expect(currentRow.attemptToken).toBe(reclaimB.attemptToken);
    expect(currentRow.failureCategory ?? null).toBeNull();
  });

  it('handles concurrent blank submission persistence racing with claimEvaluationAttempt safely', async () => {
    const harness = createSharedPrismaHarness();
    harness.seedEndedEvaluatingRound();
    const service = new EvaluationService();

    await service.ensureRoundEvaluations(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
      },
      { prisma: harness.prisma as never },
    );

    const [blankOutcome, claimOutcome] = await Promise.all([
      service.evaluateSubmissionAttempt(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          targetWord: 'cat',
          difficulty: 'easy',
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          submission: {
            submissionId: 'sub_1',
            guestId: 'guest_1',
            isBlank: true,
            imagePath: null,
          },
        },
        { prisma: harness.prisma as never, drawingJudge: makeJudge(vi.fn()) },
      ),
      service.claimEvaluationAttempt(
        { submissionId: 'sub_1' },
        { prisma: harness.prisma as never },
      ),
    ]);

    expect(blankOutcome.status).toBe('SUCCEEDED');
    expect(claimOutcome.claimed).toBe(false);
    expect(claimOutcome).toEqual({
      claimed: false,
      reason: 'ALREADY_SUCCEEDED',
    });
  });
});

describe('M5.6C.4 Match Result Handoff', () => {
  const MODEL_ID = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
  const RUBRIC_VERSION = 'v1';

  it('reconstructs persisted Evaluation scores by participant ID regardless of submission array order, and returns null when incomplete', async () => {
    const harness = createSharedPrismaHarness();
    // Seed submissions in reversed [playerTwo, playerOne] order
    harness.seedEndedEvaluatingRound({
      subs: [
        { id: 'sub_2', roundId: 'round_1', guestId: 'guest_2' },
        { id: 'sub_1', roundId: 'round_1', guestId: 'guest_1' },
      ],
    });
    const service = new EvaluationService();

    // Missing evaluations -> null
    expect(
      await service.readRoundResultInputIfReady(
        { roomId: 'room_1', matchId: 'match_1', roundId: 'round_1' },
        { prisma: harness.prisma as never },
      ),
    ).toBeNull();

    // One SUCCEEDED, one FAILED -> null (never partial)
    harness.evaluations.set('sub_1', {
      id: 'e1',
      submissionId: 'sub_1',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'SUCCEEDED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      recognizabilityScore: 30,
      keyFeaturesScore: 25,
      relevanceScore: 15,
      completenessScore: 10,
      totalScore: 80,
    });
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      totalScore: null,
    });
    expect(
      await service.readRoundResultInputIfReady(
        { roomId: 'room_1', matchId: 'match_1', roundId: 'round_1' },
        { prisma: harness.prisma as never },
      ),
    ).toBeNull();

    // Both SUCCEEDED -> reconstructs in [p1, p2] participant order
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'SUCCEEDED',
      attempts: 1,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      lastAttemptAt: null,
      recognizabilityScore: 20,
      keyFeaturesScore: 15,
      relevanceScore: 10,
      completenessScore: 5,
      totalScore: 50,
    });
    const ready = await service.readRoundResultInputIfReady(
      { roomId: 'room_1', matchId: 'match_1', roundId: 'round_1' },
      { prisma: harness.prisma as never },
    );
    expect(ready).toEqual({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      scores: [
        {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          totalScore: 80,
          breakdown: {
            recognizabilityScore: 30,
            keyFeaturesScore: 25,
            relevanceScore: 15,
            completenessScore: 10,
          },
        },
        {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          totalScore: 50,
          breakdown: {
            recognizabilityScore: 20,
            keyFeaturesScore: 15,
            relevanceScore: 10,
            completenessScore: 5,
          },
        },
      ],
    });

    // Incomplete breakdown (missing components) -> 409 CONFLICT, never fabricated as 0
    harness.evaluations.get('sub_2')!.completenessScore = null;
    await expect(
      service.readRoundResultInputIfReady(
        { roomId: 'room_1', matchId: 'match_1', roundId: 'round_1' },
        { prisma: harness.prisma as never },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Model/rubric mismatch -> 409 CONFLICT
    harness.evaluations.get('sub_2')!.completenessScore = 5;
    harness.evaluations.get('sub_2')!.modelId = 'other/model';
    await expect(
      service.readRoundResultInputIfReady(
        { roomId: 'room_1', matchId: 'match_1', roundId: 'round_1' },
        { prisma: harness.prisma as never },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('hands off persisted SUCCEEDED scores to MatchResultService atomically, prevents duplicate increments, and reapplies without calling judge', async () => {
    const room = {
      id: 'room_1',
      status: 'EVALUATING',
      rounds: 3,
      closedAt: null,
      lastActivityAt: new Date(),
      memberships: [
        { guestId: 'guest_1', leftAt: null },
        { guestId: 'guest_2', leftAt: null },
      ],
    };
    const match = {
      id: 'match_1',
      roomId: 'room_1',
      status: 'EVALUATING',
      currentRoundNumber: 1,
      playerOneGuestId: 'guest_1',
      playerTwoGuestId: 'guest_2',
      playerOneScore: 0,
      playerTwoScore: 0,
      winnerGuestId: null,
    };
    const round = {
      id: 'round_1',
      matchId: 'match_1',
      roundNumber: 1,
      isSuddenDeath: false,
      targetWord: 'house',
      status: 'ENDED' as const,
    };
    const submissions = [
      { id: 'sub_1', roundId: 'round_1', guestId: 'guest_1', isBlank: false },
      { id: 'sub_2', roundId: 'round_1', guestId: 'guest_2', isBlank: false },
    ];
    const evaluations = new Map<string, EvalRow>();
    let evalSeq = 1;
    let txQueue = Promise.resolve();

    const prisma = {
      room: {
        findUnique: vi.fn(async () => room),
        update: vi.fn(async ({ data }: { data: { status?: string } }) => {
          if (data.status) room.status = data.status;
          return room;
        }),
      },
      roomMembership: { findUnique: vi.fn(async () => null) },
      match: {
        update: vi.fn(
          async ({
            data,
          }: {
            data: {
              status?: string;
              playerOneScore?: number;
              playerTwoScore?: number;
            };
          }) => {
            if (data.status) match.status = data.status;
            if (data.playerOneScore !== undefined) {
              match.playerOneScore = data.playerOneScore;
            }
            if (data.playerTwoScore !== undefined) {
              match.playerTwoScore = data.playerTwoScore;
            }
            return match;
          },
        ),
      },
      round: {
        findUnique: vi.fn(async () => ({
          ...round,
          match,
          submissions: submissions.map((s) => ({
            ...s,
            evaluation: evaluations.get(s.id) ?? null,
          })),
        })),
      },
      evaluation: {
        createMany: vi.fn(
          async ({
            data,
          }: {
            data: Array<{
              submissionId: string;
              modelId: string;
              rubricVersion: string;
              status: 'PENDING';
              attempts: number;
            }>;
          }) => {
            let count = 0;
            for (const item of data) {
              if (!evaluations.has(item.submissionId)) {
                evaluations.set(item.submissionId, {
                  id: `eval_${evalSeq++}`,
                  submissionId: item.submissionId,
                  modelId: item.modelId,
                  rubricVersion: item.rubricVersion,
                  status: item.status,
                  attempts: item.attempts,
                  attemptToken: null,
                  processingStartedAt: null,
                  leaseExpiresAt: null,
                  lastAttemptAt: null,
                  totalScore: null,
                });
                count++;
              }
            }
            return { count };
          },
        ),
        findMany: vi.fn(
          async ({ where }: { where: { submissionId: { in: string[] } } }) =>
            where.submissionId.in
              .map((id) => evaluations.get(id))
              .filter((r): r is EvalRow => Boolean(r)),
        ),
        findUnique: vi.fn(
          async ({ where }: { where: { submissionId: string } }) =>
            evaluations.get(where.submissionId) ?? null,
        ),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            const row = evaluations.get(where.submissionId as string);
            if (!row) return { count: 0 };
            if (where.status && row.status !== where.status)
              return { count: 0 };
            if (where.attemptToken && row.attemptToken !== where.attemptToken) {
              return { count: 0 };
            }
            if (Array.isArray(where.OR)) {
              const matchesOr = where.OR.some(
                (cond: Record<string, unknown>) => {
                  if (cond.status === 'PENDING') {
                    return row.status === 'PENDING';
                  }
                  if (
                    cond.status === 'PROCESSING' &&
                    cond.leaseExpiresAt &&
                    typeof cond.leaseExpiresAt === 'object' &&
                    'lte' in cond.leaseExpiresAt
                  ) {
                    return (
                      row.status === 'PROCESSING' &&
                      row.leaseExpiresAt !== null &&
                      row.leaseExpiresAt.getTime() <=
                        (cond.leaseExpiresAt as { lte: Date }).lte.getTime()
                    );
                  }
                  return false;
                },
              );
              if (!matchesOr) return { count: 0 };
            }
            for (const [k, v] of Object.entries(data)) {
              if (
                k === 'attempts' &&
                v &&
                typeof v === 'object' &&
                'increment' in v
              ) {
                row.attempts += (v as { increment: number }).increment;
              } else {
                (row as unknown as Record<string, unknown>)[k] = v;
              }
            }
            return { count: 1 };
          },
        ),
      },
      $executeRaw: vi.fn(async () => 1),
      $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) => {
        const prev = txQueue;
        let release!: () => void;
        txQueue = new Promise<void>((resolve) => {
          release = resolve;
        });
        await prev;
        try {
          return await cb(prisma);
        } finally {
          release();
        }
      }),
    };

    const evaluateSubmissionSpy = vi.fn(async (req) => ({
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      score: {
        submissionId: req.submission.submissionId,
        guestId: req.submission.guestId,
        totalScore: req.submission.guestId === 'guest_1' ? 88 : 64,
        breakdown: {
          recognizabilityScore: req.submission.guestId === 'guest_1' ? 35 : 25,
          keyFeaturesScore: req.submission.guestId === 'guest_1' ? 25 : 20,
          relevanceScore: req.submission.guestId === 'guest_1' ? 14 : 10,
          completenessScore: req.submission.guestId === 'guest_1' ? 14 : 9,
        },
      },
    }));

    const judge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: evaluateSubmissionSpy,
      evaluateRound: vi.fn(),
    };

    const handoffContext = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      roundNumber: 1,
      isSuddenDeath: false,
      targetWord: 'house',
      difficulty: 'medium' as const,
      revealedAt: new Date('2026-12-17T01:00:00.000Z'),
      submissions: [
        {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: 'p1',
          submittedAt: new Date('2026-12-17T00:59:30.000Z'),
        },
        {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          isBlank: false,
          imagePath: 'p2',
          submittedAt: new Date('2026-12-17T00:59:40.000Z'),
        },
      ] as const,
      artifactStore: new InMemorySubmissionArtifactStore(),
    };

    const resultService = new MatchResultService();
    const evaluationService = new EvaluationService();

    // 1. Concurrent handoff calls -> scores applied once (88 and 64), second is alreadyApplied=true
    const [firstHandoff, secondHandoff] = await Promise.all([
      evaluateRevealedRoundWithJudge(handoffContext, {
        prisma: prisma as never,
        drawingJudge: judge,
        evaluationService,
        matchResultService: resultService,
      }),
      evaluateRevealedRoundWithJudge(handoffContext, {
        prisma: prisma as never,
        drawingJudge: judge,
        evaluationService,
        matchResultService: resultService,
      }),
    ]);

    expect(match.status).toBe('ROUND_RESULT');
    expect(room.status).toBe('ROUND_RESULT');
    expect(match.playerOneScore).toBe(88);
    expect(match.playerTwoScore).toBe(64);
    expect(evaluateSubmissionSpy).toHaveBeenCalledTimes(2);
    const appliedFlags = [
      firstHandoff.appliedResult?.alreadyApplied,
      secondHandoff.appliedResult?.alreadyApplied,
    ].sort();
    expect(appliedFlags).toEqual([false, true]);

    // 2. Simulate crash after both Evaluations SUCCEEDED while Match is still EVALUATING ->
    //    reapplication reconstructs from DB and applies WITHOUT calling DrawingJudge again
    match.status = 'EVALUATING';
    room.status = 'EVALUATING';
    match.playerOneScore = 0;
    match.playerTwoScore = 0;
    evaluateSubmissionSpy.mockClear();

    const reapplied = await evaluateRevealedRoundWithJudge(handoffContext, {
      prisma: prisma as never,
      drawingJudge: judge,
      evaluationService,
      matchResultService: resultService,
    });
    expect(evaluateSubmissionSpy).not.toHaveBeenCalled();
    expect(reapplied.appliedResult?.alreadyApplied).toBe(false);
    expect(match.status).toBe('ROUND_RESULT');
    expect(match.playerOneScore).toBe(88);
    expect(match.playerTwoScore).toBe(64);
  });
});
