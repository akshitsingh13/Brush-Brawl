import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type DrawingOperation,
  type GuestIdentity,
} from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import { EvaluationService } from '../dist/modules/ai-judge/evaluation.service.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import type { DrawingJudge } from '../dist/modules/ai-judge/judge.contract.js';
import {
  computeRetryBackoffMs,
  getMaxAutomaticAttempts,
  getNextAutomaticRetryAt,
  JudgeProviderError,
  type JudgeFailureCategory,
} from '../dist/modules/ai-judge/judge.schema.js';
import { MatchRecoveryService } from '../dist/modules/match/matchRecovery.service.js';
import { MatchResultService } from '../dist/modules/match/matchResult.service.js';
import { MatchRevealService } from '../dist/modules/match/matchReveal.service.js';
import {
  buildSubmissionArtifactPath,
  InMemorySubmissionArtifactStore,
} from '../dist/modules/match/submissionArtifact.store.js';

const MODEL_ID = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const RUBRIC_VERSION = 'v1';

const SAMPLE_STROKE: DrawingOperation = {
  sequence: 1,
  type: 'stroke',
  tool: 'brush',
  color: '#1F2937',
  size: 6,
  opacity: 1,
  points: [
    { x: 0.1, y: 0.1 },
    { x: 0.4, y: 0.5 },
  ],
};

function createM56dPrismaHarness() {
  const room = {
    id: 'room_d1',
    code: 'ABCD23',
    hostId: 'guest_1',
    status: 'EVALUATING',
    joinOpen: false,
    difficulty: 'medium' as const,
    rounds: 3,
    roundDurationSeconds: 60,
    lastActivityAt: new Date('2026-12-17T01:00:00.000Z'),
    createdAt: new Date('2026-12-17T00:55:00.000Z'),
    closedAt: null as Date | null,
    memberships: [
      {
        roomId: 'room_d1',
        guestId: 'guest_1',
        isReady: true,
        leftAt: null as Date | null,
        joinedAt: new Date('2026-12-17T00:55:00.000Z'),
        guest: { id: 'guest_1', username: 'Alice', avatar: 'brush' },
      },
      {
        roomId: 'room_d1',
        guestId: 'guest_2',
        isReady: true,
        leftAt: null as Date | null,
        joinedAt: new Date('2026-12-17T00:55:00.000Z'),
        guest: { id: 'guest_2', username: 'Bob', avatar: 'pencil' },
      },
    ],
  };

  const match = {
    id: 'match_d1',
    roomId: 'room_d1',
    status: 'EVALUATING',
    currentRoundNumber: 1,
    playerOneGuestId: 'guest_1',
    playerTwoGuestId: 'guest_2',
    playerOneScore: 0,
    playerTwoScore: 0,
    winnerGuestId: null as string | null,
    startedAt: new Date('2026-12-17T00:58:00.000Z'),
    completedAt: null as Date | null,
    createdAt: new Date('2026-12-17T00:58:00.000Z'),
    updatedAt: new Date('2026-12-17T01:00:00.000Z'),
  };

  const round = {
    id: 'round_d1',
    matchId: 'match_d1',
    roundNumber: 1,
    isSuddenDeath: false,
    targetWord: 'house',
    status: 'ENDED' as const,
    startedAt: new Date('2026-12-17T00:59:00.000Z'),
    endsAt: new Date('2026-12-17T01:00:00.000Z'),
    endedAt: new Date('2026-12-17T01:00:00.000Z'),
    revealedAt: new Date('2026-12-17T01:00:01.000Z') as Date | null,
  };

  const submissions = [
    {
      id: 'sub_1',
      roundId: 'round_d1',
      guestId: 'guest_1',
      imagePath: buildSubmissionArtifactPath('room_d1', 'round_d1', 'guest_1'),
      isBlank: false,
      submittedAt: new Date('2026-12-17T00:59:45.000Z'),
    },
    {
      id: 'sub_2',
      roundId: 'round_d1',
      guestId: 'guest_2',
      imagePath: buildSubmissionArtifactPath('room_d1', 'round_d1', 'guest_2'),
      isBlank: false,
      submittedAt: new Date('2026-12-17T00:59:50.000Z'),
    },
  ];

  const evaluations = new Map<string, Record<string, unknown>>();
  let evalSeq = 1;
  let txQueue = Promise.resolve();

  const prisma = {
    room: {
      findMany: vi.fn(async () =>
        room.closedAt === null ? [{ ...room }] : [],
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === room.id ? { ...room } : null,
      ),
      update: vi.fn(async ({ data }: { data: { status?: string } }) => {
        if (data.status) room.status = data.status;
        return { ...room };
      }),
    },
    roomMembership: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { roomId_guestId: { roomId: string; guestId: string } };
        }) =>
          room.memberships.find(
            (m) =>
              m.roomId === where.roomId_guestId.roomId &&
              m.guestId === where.roomId_guestId.guestId,
          ) ?? null,
      ),
    },
    match: {
      findFirst: vi.fn(async () => ({
        ...match,
        rounds: [
          {
            ...round,
            submissions: submissions.map((s) => ({
              ...s,
              evaluation: evaluations.get(s.id) ?? null,
            })),
          },
        ],
      })),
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
          return { ...match };
        },
      ),
    },
    round: {
      findFirst: vi.fn(async () => ({
        ...round,
        match: { ...match, room: { ...room } },
        submissions: submissions.map((s) => ({
          ...s,
          evaluation: evaluations.get(s.id) ?? null,
        })),
      })),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === round.id
          ? {
              ...round,
              match: { ...match, room: { ...room } },
              submissions: submissions.map((s) => ({
                ...s,
                evaluation: evaluations.get(s.id) ?? null,
              })),
            }
          : null,
      ),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    evaluation: {
      createMany: vi.fn(
        async ({ data }: { data: Array<Record<string, unknown>> }) => {
          let count = 0;
          for (const item of data) {
            const subId = item.submissionId as string;
            if (!evaluations.has(subId)) {
              evaluations.set(subId, {
                id: `eval_${evalSeq++}`,
                manualRetryBatchesUsed: 0,
                failureCategory: null,
                isRetryable: null,
                errorMessage: null,
                attemptToken: null,
                processingStartedAt: null,
                leaseExpiresAt: null,
                lastAttemptAt: null,
                recognizabilityScore: null,
                keyFeaturesScore: null,
                relevanceScore: null,
                completenessScore: null,
                totalScore: null,
                evaluatedAt: null,
                ...item,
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
            .filter(Boolean)
            .map((r) => ({ ...r })),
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
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const row = evaluations.get(where.submissionId as string);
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
          if (where.attempts !== undefined && row.attempts !== where.attempts) {
            return { count: 0 };
          }
          if (
            where.manualRetryBatchesUsed !== undefined &&
            row.manualRetryBatchesUsed !== where.manualRetryBatchesUsed
          ) {
            return { count: 0 };
          }
          if (
            where.lastAttemptAt !== undefined &&
            (row.lastAttemptAt as Date | null)?.getTime() !==
              (where.lastAttemptAt as Date | null)?.getTime()
          ) {
            return { count: 0 };
          }
          if (Array.isArray(where.OR)) {
            const matchesOr = where.OR.some((cond: Record<string, unknown>) => {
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
                  (row.leaseExpiresAt as Date).getTime() <=
                    (cond.leaseExpiresAt as { lte: Date }).lte.getTime()
                );
              }
              return false;
            });
            if (!matchesOr) return { count: 0 };
          }

          for (const [k, v] of Object.entries(data)) {
            if (v && typeof v === 'object' && 'increment' in v) {
              row[k] =
                ((row[k] as number | undefined) ?? 0) +
                (v as { increment: number }).increment;
            } else {
              row[k] = v;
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

  return { prisma, room, match, round, submissions, evaluations };
}

describe('M5.6D Automatic Retry, Recovery & Manual Retry', () => {
  it('enforces exact automatic attempt limits and deterministic backoff per failure category', async () => {
    const categories3Attempts: JudgeFailureCategory[] = [
      'TIMEOUT',
      'NETWORK_FAILURE',
      'PROVIDER_UNAVAILABLE',
      'INCOMPLETE_RESPONSE',
      'RATE_LIMITED',
    ];
    for (const cat of categories3Attempts) {
      expect(getMaxAutomaticAttempts(cat)).toBe(3);
    }
    expect(getMaxAutomaticAttempts('PARSE_FAILURE')).toBe(2);

    const nonRetryable: Array<JudgeFailureCategory | null> = [
      'SCHEMA_VALIDATION_FAILURE',
      'SCORE_VALIDATION_FAILURE',
      'AUTH_FAILURE',
      'INVALID_RESPONSE',
      'PROVIDER_REFUSAL',
      null,
    ];
    for (const cat of nonRetryable) {
      expect(getMaxAutomaticAttempts(cat)).toBe(1);
    }

    // RATE_LIMITED uses longer backoff (5s, 10s) than TIMEOUT (1.5s, 3s)
    expect(computeRetryBackoffMs('RATE_LIMITED', 1)).toBe(5_000);
    expect(computeRetryBackoffMs('RATE_LIMITED', 2)).toBe(10_000);
    expect(computeRetryBackoffMs('TIMEOUT', 1)).toBe(1_500);
    expect(computeRetryBackoffMs('TIMEOUT', 2)).toBe(3_000);

    // Run automatic retry loop with injected clock + sleep for TIMEOUT (succeeds on 3rd attempt)
    const harness = createM56dPrismaHarness();
    const service = new EvaluationService();
    await service.ensureRoundEvaluations(
      {
        roomId: 'room_d1',
        matchId: 'match_d1',
        roundId: 'round_d1',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
      },
      { prisma: harness.prisma as never },
    );

    let nowMs = new Date('2026-12-17T01:00:00.000Z').getTime();
    const sleepDelays: number[] = [];
    let calls = 0;
    const judge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: vi.fn(async (req) => {
        calls++;
        if (calls < 3) {
          throw new JudgeProviderError(
            504,
            'INTERNAL_ERROR',
            'TIMEOUT',
            'Timed out.',
          );
        }
        return {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          score: {
            submissionId: req.submission.submissionId,
            guestId: req.submission.guestId,
            totalScore: 81,
            breakdown: {
              recognizabilityScore: 32,
              keyFeaturesScore: 25,
              relevanceScore: 12,
              completenessScore: 12,
            },
          },
        };
      }),
      evaluateRound: vi.fn(),
    };

    const outcome = await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_d1',
        matchId: 'match_d1',
        roundId: 'round_d1',
        targetWord: 'house',
        difficulty: 'medium',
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
        drawingJudge: judge,
        enableAutomaticRetries: true,
        now: () => new Date(nowMs),
        sleep: async (ms) => {
          sleepDelays.push(ms);
          nowMs += ms;
        },
      },
    );

    expect(outcome).toMatchObject({
      status: 'SUCCEEDED',
      score: { totalScore: 81 },
    });
    expect(calls).toBe(3);
    expect(sleepDelays).toEqual([1_500, 3_000]);
    expect(harness.evaluations.get('sub_1')?.attempts).toBe(3);

    // PARSE_FAILURE allows at most 1 retry (2 total attempts)
    calls = 0;
    sleepDelays.length = 0;
    const parseFailJudge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: vi.fn(async () => {
        calls++;
        throw new JudgeProviderError(
          502,
          'INTERNAL_ERROR',
          'PARSE_FAILURE',
          'Invalid JSON.',
        );
      }),
      evaluateRound: vi.fn(),
    };
    const parseOutcome = await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_d1',
        matchId: 'match_d1',
        roundId: 'round_d1',
        targetWord: 'house',
        difficulty: 'medium',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          isBlank: false,
          imagePath: 'p2',
        },
      },
      {
        prisma: harness.prisma as never,
        drawingJudge: parseFailJudge,
        enableAutomaticRetries: true,
        now: () => new Date(nowMs),
        sleep: async (ms) => {
          sleepDelays.push(ms);
          nowMs += ms;
        },
      },
    );
    expect(parseOutcome).toMatchObject({
      status: 'FAILED',
      failureCategory: 'PARSE_FAILURE',
    });
    expect(calls).toBe(2);
    expect(sleepDelays).toEqual([1_500]);
    expect(harness.evaluations.get('sub_2')?.attempts).toBe(2);
  });

  it('does not retry non-retryable categories or unexpected errors, and enforces retry schedule', async () => {
    const harness = createM56dPrismaHarness();
    const service = new EvaluationService();
    await service.ensureRoundEvaluations(
      {
        roomId: 'room_d1',
        matchId: 'match_d1',
        roundId: 'round_d1',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
      },
      { prisma: harness.prisma as never },
    );

    const refusalJudge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: vi.fn(async () => {
        throw new JudgeProviderError(
          502,
          'INTERNAL_ERROR',
          'PROVIDER_REFUSAL',
          'Refused.',
        );
      }),
      evaluateRound: vi.fn(),
    };
    const sleepSpy = vi.fn();
    const refOutcome = await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_d1',
        matchId: 'match_d1',
        roundId: 'round_d1',
        targetWord: 'house',
        difficulty: 'medium',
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
        drawingJudge: refusalJudge,
        enableAutomaticRetries: true,
        sleep: sleepSpy,
      },
    );
    expect(refOutcome).toMatchObject({
      status: 'FAILED',
      failureCategory: 'PROVIDER_REFUSAL',
      isRetryable: false,
    });
    expect(sleepSpy).not.toHaveBeenCalled();
    expect(harness.evaluations.get('sub_1')?.attempts).toBe(1);

    // Retry schedule enforcement: RETRY_NOT_DUE before nextRetryAt, succeeds at/after
    const t0 = new Date('2026-12-17T01:00:00.000Z');
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      failureCategory: 'RATE_LIMITED',
      isRetryable: true,
      lastAttemptAt: t0,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      totalScore: null,
    });
    const beforeDue = await service.claimEvaluationAttempt(
      { submissionId: 'sub_2', mode: 'auto_retry' },
      {
        prisma: harness.prisma as never,
        now: () => new Date(t0.getTime() + 4_999),
      },
    );
    expect(beforeDue).toMatchObject({
      claimed: false,
      reason: 'RETRY_NOT_DUE',
    });

    const atDue = await service.claimEvaluationAttempt(
      { submissionId: 'sub_2', mode: 'auto_retry' },
      {
        prisma: harness.prisma as never,
        now: () => new Date(t0.getTime() + 5_000),
      },
    );
    expect(atDue).toMatchObject({ claimed: true, attempts: 2 });

    // Malformed FAILED state (isRetryable=true with failureCategory=null) -> INCONSISTENT_STATE
    harness.evaluations.set('sub_bad', {
      id: 'e_bad',
      submissionId: 'sub_bad',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      failureCategory: null,
      isRetryable: true,
      lastAttemptAt: t0,
      attemptToken: null,
      processingStartedAt: null,
      leaseExpiresAt: null,
      totalScore: null,
    });
    expect(
      getNextAutomaticRetryAt({
        failureCategory: null,
        isRetryable: true,
        attempts: 1,
        lastAttemptAt: t0,
      }),
    ).toBeNull();
    expect(
      await service.claimEvaluationAttempt(
        { submissionId: 'sub_bad', mode: 'auto_retry' },
        { prisma: harness.prisma as never, now: () => t0 },
      ),
    ).toEqual({ claimed: false, reason: 'INCONSISTENT_STATE' });
  });

  it('recovers already-revealed EVALUATING matches on startup: applies persisted SUCCEEDED scores without AI call and resumes partial evaluations', async () => {
    const harness = createM56dPrismaHarness();
    const artifactStore = new InMemorySubmissionArtifactStore();
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_d1',
      matchId: 'match_d1',
      roundId: 'round_d1',
      guestId: 'guest_1',
      operations: [SAMPLE_STROKE],
    });
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_d1',
      matchId: 'match_d1',
      roundId: 'round_d1',
      guestId: 'guest_2',
      operations: [SAMPLE_STROKE],
    });

    // Case A: P1 SUCCEEDED, P2 eligible FAILED (RATE_LIMITED, past backoff) -> only P2 evaluated
    const t0 = new Date('2026-12-17T00:59:50.000Z');
    const tNow = new Date('2026-12-17T01:00:10.000Z');
    harness.evaluations.set('sub_1', {
      id: 'e1',
      submissionId: 'sub_1',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'SUCCEEDED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      recognizabilityScore: 36,
      keyFeaturesScore: 26,
      relevanceScore: 14,
      completenessScore: 14,
      totalScore: 90,
      evaluatedAt: t0,
      lastAttemptAt: t0,
    });
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      failureCategory: 'RATE_LIMITED',
      isRetryable: true,
      lastAttemptAt: t0,
      totalScore: null,
    });

    const evalSpy = vi.fn(async (req) => ({
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      score: {
        submissionId: req.submission.submissionId,
        guestId: req.submission.guestId,
        totalScore: 70,
        breakdown: {
          recognizabilityScore: 28,
          keyFeaturesScore: 20,
          relevanceScore: 12,
          completenessScore: 10,
        },
      },
    }));
    const judge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: evalSpy,
      evaluateRound: vi.fn(),
    };
    const emit = vi.fn();
    const io = { to: vi.fn(() => ({ emit })) } as never;

    const recoveryService = new MatchRecoveryService();
    const resultService = new MatchResultService();
    const evaluationService = new EvaluationService();

    const startupRes = await recoveryService.recoverActiveMatchesOnStartup({
      prisma: harness.prisma as never,
      io,
      artifactStore,
      drawingJudge: judge,
      evaluationService,
      matchResultService: resultService,
      matchRevealService: new MatchRevealService(),
      now: () => tNow,
      sleep: async () => {},
    });

    expect(startupRes.recoveredMatchIds).toEqual(['match_d1']);
    // Only sub_2 called NVIDIA; sub_1 was already SUCCEEDED; round:reveal was NOT re-emitted
    expect(evalSpy).toHaveBeenCalledTimes(1);
    expect(evalSpy.mock.calls[0]?.[0].submission.submissionId).toBe('sub_2');
    expect(harness.match.status).toBe('ROUND_RESULT');
    expect(harness.match.playerOneScore).toBe(90);
    expect(harness.match.playerTwoScore).toBe(70);

    // Case B: Both already SUCCEEDED while Match is EVALUATING -> startup recovery applies with 0 AI calls
    harness.match.status = 'EVALUATING';
    harness.room.status = 'EVALUATING';
    harness.match.playerOneScore = 0;
    harness.match.playerTwoScore = 0;
    evalSpy.mockClear();

    const recoveryService2 = new MatchRecoveryService();
    await recoveryService2.recoverActiveMatchesOnStartup({
      prisma: harness.prisma as never,
      io,
      artifactStore,
      drawingJudge: judge,
      evaluationService,
      matchResultService: resultService,
      matchRevealService: new MatchRevealService(),
      now: () => tNow,
    });
    expect(evalSpy).not.toHaveBeenCalled();
    expect(harness.match.status).toBe('ROUND_RESULT');
    expect(harness.match.playerOneScore).toBe(90);
    expect(harness.match.playerTwoScore).toBe(70);

    // Repeated recovery invocation is idempotent (no double increment)
    const recoveryService3 = new MatchRecoveryService();
    await recoveryService3.recoverActiveMatchesOnStartup({
      prisma: harness.prisma as never,
      io,
      artifactStore,
      drawingJudge: judge,
      evaluationService,
      matchResultService: resultService,
      matchRevealService: new MatchRevealService(),
      now: () => tNow,
    });
    expect(harness.match.playerOneScore).toBe(90);
    expect(harness.match.playerTwoScore).toBe(70);
  });

  it('enforces manual retry authorization, one-batch limit, cumulative attempts, SUCCEEDED protection, and concurrent-attempt safety', async () => {
    const harness = createM56dPrismaHarness();
    const service = new EvaluationService();
    const t0 = new Date('2026-12-17T01:00:00.000Z');

    harness.evaluations.set('sub_1', {
      id: 'e1',
      submissionId: 'sub_1',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 3,
      manualRetryBatchesUsed: 0,
      failureCategory: 'TIMEOUT',
      isRetryable: true,
      lastAttemptAt: t0,
      totalScore: null,
    });

    const alice: GuestIdentity = {
      guestId: 'guest_1',
      username: 'Alice',
      avatar: 'brush',
    };
    const bob: GuestIdentity = {
      guestId: 'guest_2',
      username: 'Bob',
      avatar: 'pencil',
    };

    const judge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: vi.fn(async (req) => ({
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        score: {
          submissionId: req.submission.submissionId,
          guestId: req.submission.guestId,
          totalScore: 76,
          breakdown: {
            recognizabilityScore: 30,
            keyFeaturesScore: 22,
            relevanceScore: 12,
            completenessScore: 12,
          },
        },
      })),
      evaluateRound: vi.fn(),
    };

    // Bob cannot manually retry Alice's submission -> 403 FORBIDDEN
    await expect(
      service.retrySubmissionManually(
        bob,
        {
          roomId: 'room_d1',
          matchId: 'match_d1',
          roundId: 'round_d1',
          submissionId: 'sub_1',
        },
        { prisma: harness.prisma as never, drawingJudge: judge },
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // Alice manually retries her FAILED submission -> succeeds with cumulative attempts = 4 and manualRetryBatchesUsed = 1
    const manualRes = await service.retrySubmissionManually(
      alice,
      {
        roomId: 'room_d1',
        matchId: 'match_d1',
        roundId: 'round_d1',
        submissionId: 'sub_1',
      },
      { prisma: harness.prisma as never, drawingJudge: judge },
    );
    expect(manualRes).toMatchObject({
      status: 'SUCCEEDED',
      score: { totalScore: 76 },
    });
    expect(harness.evaluations.get('sub_1')?.attempts).toBe(4);
    expect(harness.evaluations.get('sub_1')?.manualRetryBatchesUsed).toBe(1);

    // Retrying a SUCCEEDED evaluation -> 409 CONFLICT
    await expect(
      service.retrySubmissionManually(
        alice,
        {
          roomId: 'room_d1',
          matchId: 'match_d1',
          roundId: 'round_d1',
          submissionId: 'sub_1',
        },
        { prisma: harness.prisma as never, drawingJudge: judge },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // If manual retry itself failed (status=FAILED, manualRetryBatchesUsed=1), a second manual retry -> 409 CONFLICT
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 4,
      manualRetryBatchesUsed: 1,
      failureCategory: 'PROVIDER_UNAVAILABLE',
      isRetryable: true,
      lastAttemptAt: t0,
      totalScore: null,
    });
    await expect(
      service.retrySubmissionManually(
        bob,
        {
          roomId: 'room_d1',
          matchId: 'match_d1',
          roundId: 'round_d1',
          submissionId: 'sub_2',
        },
        { prisma: harness.prisma as never, drawingJudge: judge },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Concurrent manual retry claim protection -> only 1 succeeds
    harness.evaluations.get('sub_2')!.manualRetryBatchesUsed = 0;
    const [m1, m2] = await Promise.all([
      service.claimEvaluationAttempt(
        { submissionId: 'sub_2', mode: 'manual_retry' },
        { prisma: harness.prisma as never, now: () => t0 },
      ),
      service.claimEvaluationAttempt(
        { submissionId: 'sub_2', mode: 'manual_retry' },
        { prisma: harness.prisma as never, now: () => t0 },
      ),
    ]);
    expect([m1.claimed, m2.claimed].sort()).toEqual([false, true]);
  });

  it('reconnect recovery completes SUCCEEDED handoff synchronously without AI call, and repeated reconnects are idempotent without re-emitting round:reveal', async () => {
    const harness = createM56dPrismaHarness();
    const t0 = new Date('2026-12-17T01:00:00.000Z');
    harness.evaluations.set('sub_1', {
      id: 'e1',
      submissionId: 'sub_1',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'SUCCEEDED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      recognizabilityScore: 34,
      keyFeaturesScore: 24,
      relevanceScore: 12,
      completenessScore: 12,
      totalScore: 82,
      evaluatedAt: t0,
      lastAttemptAt: t0,
    });
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'SUCCEEDED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      recognizabilityScore: 28,
      keyFeaturesScore: 20,
      relevanceScore: 11,
      completenessScore: 10,
      totalScore: 69,
      evaluatedAt: t0,
      lastAttemptAt: t0,
    });

    const evalSpy = vi.fn();
    const judge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: evalSpy,
      evaluateRound: vi.fn(),
    };
    const emit = vi.fn();
    const io = { to: vi.fn(() => ({ emit })) } as never;
    const recoveryService = new MatchRecoveryService();
    const alice: GuestIdentity = {
      guestId: 'guest_1',
      username: 'Alice',
      avatar: 'brush',
    };

    const artifactStore = new InMemorySubmissionArtifactStore();
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_d1',
      matchId: 'match_d1',
      roundId: 'round_d1',
      guestId: 'guest_1',
      operations: [SAMPLE_STROKE],
    });
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_d1',
      matchId: 'match_d1',
      roundId: 'round_d1',
      guestId: 'guest_2',
      operations: [SAMPLE_STROKE],
    });

    const snapshot1 = await recoveryService.getRecoveryState(alice, 'room_d1', {
      prisma: harness.prisma as never,
      io,
      artifactStore,
      drawingJudge: judge,
      evaluationService: new EvaluationService(),
      matchResultService: new MatchResultService(),
      matchRevealService: new MatchRevealService(),
      now: () => t0,
    });

    expect(evalSpy).not.toHaveBeenCalled();
    expect(snapshot1.room.status).toBe('ROUND_RESULT');
    expect(snapshot1.roundResult).not.toBeNull();
    expect(snapshot1.roundResult?.results[0].roundScore).toBe(82);
    expect(snapshot1.roundResult?.results[1].roundScore).toBe(69);
    // Already-revealed round must NOT re-emit round:reveal
    const revealEmits = emit.mock.calls.filter(
      (c) => c[0] === SOCKET_EVENTS.ROUND_REVEAL,
    );
    expect(revealEmits).toHaveLength(0);

    // Repeated reconnect returns already-applied ROUND_RESULT without re-applying scores
    const snapshot2 = await recoveryService.getRecoveryState(alice, 'room_d1', {
      prisma: harness.prisma as never,
      io,
      artifactStore,
      drawingJudge: judge,
      evaluationService: new EvaluationService(),
      matchResultService: new MatchResultService(),
      matchRevealService: new MatchRevealService(),
      now: () => t0,
    });
    expect(snapshot2.room.status).toBe('ROUND_RESULT');
    expect(harness.match.playerOneScore).toBe(82);
    expect(harness.match.playerTwoScore).toBe(69);
  });

  it('reconnect recovery resumes eligible FAILED/PENDING work in background, respects active leases & retry deadlines, and deduplicates repeated reconnects', async () => {
    const harness = createM56dPrismaHarness();
    const t0 = new Date('2026-12-17T01:00:00.000Z');
    const alice: GuestIdentity = {
      guestId: 'guest_1',
      username: 'Alice',
      avatar: 'brush',
    };

    // 1. One SUCCEEDED + one retry-eligible FAILED (RATE_LIMITED, past 5s backoff)
    harness.evaluations.set('sub_1', {
      id: 'e1',
      submissionId: 'sub_1',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'SUCCEEDED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      recognizabilityScore: 30,
      keyFeaturesScore: 22,
      relevanceScore: 12,
      completenessScore: 10,
      totalScore: 74,
      evaluatedAt: t0,
      lastAttemptAt: t0,
    });
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      failureCategory: 'RATE_LIMITED',
      isRetryable: true,
      lastAttemptAt: t0,
      totalScore: null,
    });

    let resolveJudge!: () => void;
    const judgeGate = new Promise<void>((r) => {
      resolveJudge = r;
    });
    const evalSpy = vi.fn(async (req) => {
      await judgeGate;
      return {
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        score: {
          submissionId: req.submission.submissionId,
          guestId: req.submission.guestId,
          totalScore: 68,
          breakdown: {
            recognizabilityScore: 26,
            keyFeaturesScore: 20,
            relevanceScore: 12,
            completenessScore: 10,
          },
        },
      };
    });
    const judge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: evalSpy,
      evaluateRound: vi.fn(),
    };

    const recoveryService = new MatchRecoveryService();
    const artifactStore = new InMemorySubmissionArtifactStore();
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_d1',
      matchId: 'match_d1',
      roundId: 'round_d1',
      guestId: 'guest_1',
      operations: [SAMPLE_STROKE],
    });
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_d1',
      matchId: 'match_d1',
      roundId: 'round_d1',
      guestId: 'guest_2',
      operations: [SAMPLE_STROKE],
    });
    const tRetryDue = new Date(t0.getTime() + 5_000);

    // Repeated reconnects while background evaluation is in flight must deduplicate and NOT block
    const snapA = await recoveryService.getRecoveryState(alice, 'room_d1', {
      prisma: harness.prisma as never,
      artifactStore,
      drawingJudge: judge,
      evaluationService: new EvaluationService(),
      matchResultService: new MatchResultService(),
      matchRevealService: new MatchRevealService(),
      now: () => tRetryDue,
      enableAutomaticRetries: true,
      sleep: async () => {},
    });
    const snapB = await recoveryService.getRecoveryState(alice, 'room_d1', {
      prisma: harness.prisma as never,
      artifactStore,
      drawingJudge: judge,
      evaluationService: new EvaluationService(),
      matchResultService: new MatchResultService(),
      matchRevealService: new MatchRevealService(),
      now: () => tRetryDue,
      enableAutomaticRetries: true,
      sleep: async () => {},
    });
    expect(snapA.room.status).toBe('EVALUATING');
    expect(snapB.room.status).toBe('EVALUATING');

    resolveJudge();
    await recoveryService.waitForInFlightEvaluationRecovery('round_d1');

    // Only sub_2 called provider once; sub_1 SUCCEEDED was preserved; handoff completed
    expect(evalSpy).toHaveBeenCalledTimes(1);
    expect(evalSpy.mock.calls[0]?.[0].submission.submissionId).toBe('sub_2');
    expect(harness.match.status).toBe('ROUND_RESULT');
    expect(harness.match.playerOneScore).toBe(74);
    expect(harness.match.playerTwoScore).toBe(68);

    // 2. Active lease + retry not due -> no provider calls
    harness.match.status = 'EVALUATING';
    harness.room.status = 'EVALUATING';
    evalSpy.mockClear();
    harness.evaluations.set('sub_1', {
      id: 'e1',
      submissionId: 'sub_1',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'PROCESSING',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      attemptToken: 'active_tok',
      processingStartedAt: t0,
      leaseExpiresAt: new Date(t0.getTime() + 45_000),
      lastAttemptAt: t0,
      totalScore: null,
    });
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'FAILED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      failureCategory: 'RATE_LIMITED',
      isRetryable: true,
      lastAttemptAt: t0,
      totalScore: null,
    });

    await recoveryService.getRecoveryState(alice, 'room_d1', {
      prisma: harness.prisma as never,
      artifactStore,
      drawingJudge: judge,
      evaluationService: new EvaluationService(),
      matchResultService: new MatchResultService(),
      matchRevealService: new MatchRevealService(),
      now: () => new Date(t0.getTime() + 2_000),
      enableAutomaticRetries: true,
      sleep: async () => {},
    });
    await recoveryService.waitForInFlightEvaluationRecovery('round_d1');
    expect(evalSpy).not.toHaveBeenCalled();

    // 3. PENDING evaluation over HTTP GET /api/rooms/:roomId/recovery does NOT block on slow provider
    let resolveSlowHttpJudge!: () => void;
    const slowHttpGate = new Promise<void>((r) => {
      resolveSlowHttpJudge = r;
    });
    const slowHttpJudge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: vi.fn(async (req) => {
        await slowHttpGate;
        return {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          score: {
            submissionId: req.submission.submissionId,
            guestId: req.submission.guestId,
            totalScore: 55,
            breakdown: {
              recognizabilityScore: 22,
              keyFeaturesScore: 15,
              relevanceScore: 9,
              completenessScore: 9,
            },
          },
        };
      }),
      evaluateRound: vi.fn(),
    };
    harness.evaluations.set('sub_1', {
      id: 'e1',
      submissionId: 'sub_1',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'PENDING',
      attempts: 0,
      manualRetryBatchesUsed: 0,
      totalScore: null,
    });
    harness.evaluations.set('sub_2', {
      id: 'e2',
      submissionId: 'sub_2',
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      status: 'SUCCEEDED',
      attempts: 1,
      manualRetryBatchesUsed: 0,
      recognizabilityScore: 24,
      keyFeaturesScore: 18,
      relevanceScore: 9,
      completenessScore: 9,
      totalScore: 60,
    });

    const httpPrisma = {
      ...harness.prisma,
      guest: {
        findUnique: vi.fn(async () => ({
          id: 'guest_1',
          username: 'Alice',
          avatar: 'brush',
          lastSeenAt: new Date(),
        })),
        update: vi.fn(async () => ({
          id: 'guest_1',
          username: 'Alice',
          avatar: 'brush',
          lastSeenAt: new Date(),
        })),
      },
    };
    const httpRecovery = new MatchRecoveryService();
    const app = createApp({
      isProduction: false,
      prisma: httpPrisma as never,
      submissionArtifactStore: artifactStore,
      matchRecoveryService: httpRecovery,
      matchRevealService: new MatchRevealService(),
      matchResultService: new MatchResultService(),
      drawingJudge: slowHttpJudge,
      evaluationService: new EvaluationService(),
    });
    const server: HttpServer = createServer(app);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as AddressInfo).port;
    try {
      const session = await createGuestSession(
        { username: 'Alice', avatar: 'brush' },
        undefined,
        {
          prisma: {
            guest: {
              create: vi.fn(async () => ({
                id: 'guest_1',
                username: 'Alice',
                avatar: 'brush',
              })),
            },
          } as never,
        },
      );
      const res = await fetch(
        `http://127.0.0.1:${port}/api/rooms/room_d1/recovery`,
        {
          headers: {
            Cookie: `${GUEST_SESSION_COOKIE_NAME}=${session.rawToken}`,
          },
        },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { room: { status: string } };
      expect(body.room.status).toBe('EVALUATING');

      resolveSlowHttpJudge();
      await httpRecovery.waitForInFlightEvaluationRecovery('round_d1');
      expect(slowHttpJudge.evaluateSubmission).toHaveBeenCalledTimes(1);
      expect(harness.match.status).toBe('ROUND_RESULT');
    } finally {
      server.close();
    }
  });
});
