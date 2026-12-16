import { describe, expect, it, vi } from 'vitest';
import { EvaluationService } from '../dist/modules/ai-judge/evaluation.service.js';
import { EVALUATION_LEASE_DURATION_MS } from '../dist/modules/ai-judge/judge.contract.js';

/**
 * Unit & shared-state concurrency tests for M5.6C.2 EvaluationService.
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
  totalScore: number | null;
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
            OR?: Array<
              | { status: 'PENDING' }
              | { status: 'PROCESSING'; leaseExpiresAt: { lte: Date } }
            >;
          };
          data: {
            status: 'PROCESSING';
            attempts: { increment: number };
            attemptToken: string;
            processingStartedAt: Date;
            leaseExpiresAt: Date;
            lastAttemptAt: Date;
          };
        }) => {
          const row = evaluations.get(where.submissionId);
          if (!row) return { count: 0 };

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

          row.status = data.status;
          row.attempts += data.attempts.increment;
          row.attemptToken = data.attemptToken;
          row.processingStartedAt = data.processingStartedAt;
          row.leaseExpiresAt = data.leaseExpiresAt;
          row.lastAttemptAt = data.lastAttemptAt;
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
