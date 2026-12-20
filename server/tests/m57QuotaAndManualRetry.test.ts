import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SOCKET_EVENTS, type DrawingOperation } from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import { EvaluationService } from '../dist/modules/ai-judge/evaluation.service.js';
import type { DrawingJudge } from '../dist/modules/ai-judge/judge.contract.js';
import { JudgeProviderError } from '../dist/modules/ai-judge/judge.schema.js';
import { NvidiaDrawingJudgeProvider } from '../dist/modules/ai-judge/nvidia.provider.js';
import {
  defaultProviderAvailabilityTracker,
  ProviderAvailabilityTracker,
} from '../dist/modules/ai-judge/providerAvailability.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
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
  type: 'stroke',
  sequence: 0,
  tool: 'brush',
  color: '#242238',
  size: 6,
  opacity: 100,
  points: [
    { x: 0.2, y: 0.2 },
    { x: 0.7, y: 0.8 },
  ],
};

function createM57Harness() {
  const t0 = new Date('2026-12-17T02:00:00.000Z');
  const room = {
    id: 'room_m57',
    code: 'M57ABC',
    hostId: 'guest_1',
    status: 'EVALUATING' as string,
    joinOpen: false,
    difficulty: 'medium' as const,
    rounds: 3,
    roundDurationSeconds: 60,
    lastActivityAt: t0,
    closedAt: null,
    createdAt: t0,
    updatedAt: t0,
    memberships: [
      {
        id: 'm1',
        roomId: 'room_m57',
        guestId: 'guest_1',
        isReady: true,
        joinedAt: t0,
        leftAt: null,
        guest: { id: 'guest_1', username: 'Alice', avatar: 'brush' },
      },
      {
        id: 'm2',
        roomId: 'room_m57',
        guestId: 'guest_2',
        isReady: true,
        joinedAt: t0,
        leftAt: null,
        guest: { id: 'guest_2', username: 'Bob', avatar: 'pencil' },
      },
    ],
  };

  const match = {
    id: 'match_m57',
    roomId: 'room_m57',
    status: 'EVALUATING' as string,
    currentRoundNumber: 1,
    playerOneGuestId: 'guest_1',
    playerTwoGuestId: 'guest_2',
    playerOneScore: 0,
    playerTwoScore: 0,
    winnerGuestId: null as string | null,
    startedAt: t0,
    completedAt: null as Date | null,
    createdAt: t0,
    updatedAt: t0,
  };

  const round = {
    id: 'round_m57',
    matchId: 'match_m57',
    roundNumber: 1,
    isSuddenDeath: false,
    targetWord: 'mountain',
    status: 'ENDED' as const,
    startedAt: t0,
    endsAt: t0,
    endedAt: t0,
    revealedAt: t0,
    createdAt: t0,
  };

  const submissions = [
    {
      id: 'sub_1',
      roundId: 'round_m57',
      guestId: 'guest_1',
      imagePath: buildSubmissionArtifactPath(
        'room_m57',
        'round_m57',
        'guest_1',
      ),
      operationsJson: [SAMPLE_STROKE],
      isBlank: false,
      submittedAt: t0,
    },
    {
      id: 'sub_2',
      roundId: 'round_m57',
      guestId: 'guest_2',
      imagePath: buildSubmissionArtifactPath(
        'room_m57',
        'round_m57',
        'guest_2',
      ),
      operationsJson: [SAMPLE_STROKE],
      isBlank: false,
      submittedAt: t0,
    },
  ];

  const evaluations = new Map<string, Record<string, unknown>>();
  evaluations.set('sub_1', {
    id: 'eval_1',
    submissionId: 'sub_1',
    modelId: MODEL_ID,
    rubricVersion: RUBRIC_VERSION,
    status: 'SUCCEEDED',
    attempts: 1,
    manualRetryBatchesUsed: 0,
    attemptToken: null,
    processingStartedAt: t0,
    leaseExpiresAt: null,
    lastAttemptAt: t0,
    recognizabilityScore: 32,
    keyFeaturesScore: 22,
    relevanceScore: 12,
    completenessScore: 12,
    totalScore: 78,
    failureCategory: null,
    isRetryable: null,
    errorMessage: null,
    evaluatedAt: t0,
  });
  evaluations.set('sub_2', {
    id: 'eval_2',
    submissionId: 'sub_2',
    modelId: MODEL_ID,
    rubricVersion: RUBRIC_VERSION,
    status: 'FAILED',
    attempts: 3,
    manualRetryBatchesUsed: 0,
    attemptToken: null,
    processingStartedAt: t0,
    leaseExpiresAt: null,
    lastAttemptAt: t0,
    recognizabilityScore: null,
    keyFeaturesScore: null,
    relevanceScore: null,
    completenessScore: null,
    totalScore: null,
    failureCategory: 'PROVIDER_UNAVAILABLE',
    isRetryable: true,
    errorMessage: 'AI judging provider returned server error (503).',
    evaluatedAt: null,
  });

  const matchEvalWhere = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ): boolean => {
    for (const [k, v] of Object.entries(where)) {
      if (k === 'OR' && Array.isArray(v)) {
        if (
          !v.some((clause) =>
            matchEvalWhere(row, clause as Record<string, unknown>),
          )
        ) {
          return false;
        }
        continue;
      }
      if (
        v !== null &&
        typeof v === 'object' &&
        'lte' in (v as Record<string, unknown>)
      ) {
        const current = row[k] as Date | null | undefined;
        const limit = (v as { lte: Date }).lte;
        if (!(current instanceof Date) || current.getTime() > limit.getTime()) {
          return false;
        }
        continue;
      }
      if (row[k] !== v) {
        return false;
      }
    }
    return true;
  };

  const prisma = {
    $queryRaw: vi.fn(async () => [{ id: 'room_m57' }]),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(prisma),
    ),
    guest: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { id?: string; sessionTokenHash?: string };
        }) => {
          if (
            where.id === 'guest_1' ||
            where.sessionTokenHash?.includes('g1')
          ) {
            return {
              id: 'guest_1',
              username: 'Alice',
              avatar: 'brush',
              lastSeenAt: new Date(),
            };
          }
          return {
            id: 'guest_2',
            username: 'Bob',
            avatar: 'pencil',
            lastSeenAt: new Date(),
          };
        },
      ),
      update: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        username: where.id === 'guest_1' ? 'Alice' : 'Bob',
        avatar: where.id === 'guest_1' ? 'brush' : 'pencil',
        lastSeenAt: new Date(),
      })),
    },
    room: {
      findUnique: vi.fn(async () => ({ ...room })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(room, data);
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
      findFirst: vi.fn(async () => ({ ...match })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(match, data);
        return { ...match };
      }),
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
      findUnique: vi.fn(async () => ({
        ...round,
        match: { ...match, room: { ...room } },
        submissions: submissions.map((s) => ({
          ...s,
          evaluation: evaluations.get(s.id) ?? null,
        })),
      })),
    },
    evaluation: {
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
          if (!row || !matchEvalWhere(row, where)) {
            return { count: 0 };
          }
          for (const [k, v] of Object.entries(data)) {
            if (
              v !== null &&
              typeof v === 'object' &&
              'increment' in (v as Record<string, unknown>)
            ) {
              row[k] =
                ((row[k] as number) ?? 0) +
                ((v as { increment: number }).increment ?? 0);
            } else {
              row[k] = v;
            }
          }
          return { count: 1 };
        },
      ),
    },
  };

  return { prisma, room, match, round, submissions, evaluations, t0 };
}

describe('M5.7 AI Failure, Quota Handling & Manual Retry', () => {
  it('distinguishes quota exhaustion from transient 429 rate limits without leaking raw provider text', async () => {
    const artifactStore = new InMemorySubmissionArtifactStore();
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_q',
      matchId: 'match_q',
      roundId: 'round_q',
      guestId: 'guest_1',
      operations: [SAMPLE_STROKE],
    });

    const quotaProvider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-secret-key-should-never-appear',
      artifactStore,
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'insufficient_quota',
                message: 'You exceeded your current quota, secret-detail',
              },
            }),
            {
              status: 429,
              headers: { 'Retry-After': '45' },
            },
          ),
      ),
    });

    let caughtQuota: unknown;
    try {
      await quotaProvider.evaluateSubmission({
        roomId: 'room_q',
        matchId: 'match_q',
        roundId: 'round_q',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_q',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: buildSubmissionArtifactPath(
            'room_q',
            'round_q',
            'guest_1',
          ),
        },
      });
    } catch (err) {
      caughtQuota = err;
    }

    expect(caughtQuota).toBeInstanceOf(JudgeProviderError);
    const quotaErr = caughtQuota as JudgeProviderError;
    expect(quotaErr.failureCategory).toBe('QUOTA_EXHAUSTED');
    expect(quotaErr.retryAfterMs).toBe(45_000);
    expect(quotaErr.message).not.toContain('nvapi-secret');
    expect(quotaErr.message).not.toContain('secret-detail');

    const rateLimitProvider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-secret-key-should-never-appear',
      artifactStore,
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { message: 'Too many requests (RPM)' } }),
            {
              status: 429,
            },
          ),
      ),
    });

    await expect(
      rateLimitProvider.evaluateSubmission({
        roomId: 'room_q',
        matchId: 'match_q',
        roundId: 'round_q',
        targetWord: 'cat',
        difficulty: 'easy',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_q',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: buildSubmissionArtifactPath(
            'room_q',
            'round_q',
            'guest_1',
          ),
        },
      }),
    ).rejects.toMatchObject({
      failureCategory: 'RATE_LIMITED',
      retryAfterMs: null,
    });
  });

  it('tracks provider availability cooldowns and omits retryAfterAt when provider gave no Retry-After', () => {
    const tracker = new ProviderAvailabilityTracker();
    const t0 = new Date('2026-12-17T02:00:00.000Z');

    tracker.markUnavailable({
      category: 'QUOTA_EXHAUSTED',
      retryAfterMs: null,
      now: t0,
    });
    const unknownRecovery = tracker.getStatus(new Date(t0.getTime() + 5_000));
    expect(unknownRecovery.available).toBe(false);
    expect(unknownRecovery.reason).toBe('QUOTA_EXHAUSTED');
    expect(unknownRecovery.retryAfterAt).toBeNull();
    expect(unknownRecovery.message).toContain('Your drawings are safely saved');
    expect(unknownRecovery.message).not.toContain(
      'availability is being checked',
    );

    tracker.markAvailable();
    tracker.markUnavailable({
      category: 'QUOTA_EXHAUSTED',
      retryAfterMs: 30_000,
      now: t0,
    });
    const knownRecovery = tracker.getStatus(new Date(t0.getTime() + 5_000));
    expect(knownRecovery.available).toBe(false);
    expect(knownRecovery.retryAfterAt).toBe(
      new Date(t0.getTime() + 30_000).toISOString(),
    );

    tracker.markAvailable();
    expect(tracker.getStatus(t0).available).toBe(true);
  });

  it('enforces manual retry auth, cooldown blocking, single-batch limit, concurrent safety, and result handoff via HTTP', async () => {
    defaultProviderAvailabilityTracker.markAvailable();
    const harness = createM57Harness();
    const artifactStore = new InMemorySubmissionArtifactStore();
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_m57',
      matchId: 'match_m57',
      roundId: 'round_m57',
      guestId: 'guest_1',
      operations: [SAMPLE_STROKE],
    });
    await artifactStore.saveCanonicalDrawing({
      roomId: 'room_m57',
      matchId: 'match_m57',
      roundId: 'round_m57',
      guestId: 'guest_2',
      operations: [SAMPLE_STROKE],
    });

    let releaseRetry!: () => void;
    const retryGate = new Promise<void>((r) => {
      releaseRetry = r;
    });
    const judge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: vi.fn(async (req) => {
        await retryGate;
        return {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          score: {
            submissionId: req.submission.submissionId,
            guestId: req.submission.guestId,
            totalScore: 84,
            breakdown: {
              recognizabilityScore: 34,
              keyFeaturesScore: 25,
              relevanceScore: 13,
              completenessScore: 12,
            },
          },
        };
      }),
      evaluateRound: vi.fn(),
    };

    const emit = vi.fn();
    const io = { to: vi.fn(() => ({ emit })) } as never;
    const app = createApp({
      isProduction: false,
      prisma: harness.prisma as never,
      submissionArtifactStore: artifactStore,
      matchRecoveryService: new MatchRecoveryService(),
      matchRevealService: new MatchRevealService(),
      matchResultService: new MatchResultService(),
      drawingJudge: judge,
      evaluationService: new EvaluationService(),
      getSocketServer: () => io,
    });

    const server: HttpServer = createServer(app);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as AddressInfo).port;

    try {
      const bobSession = await createGuestSession(
        { username: 'Bob', avatar: 'pencil' },
        undefined,
        {
          prisma: {
            guest: {
              create: vi.fn(async () => ({
                id: 'guest_2',
                username: 'Bob',
                avatar: 'pencil',
              })),
            },
          } as never,
        },
      );
      const aliceSession = await createGuestSession(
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

      // Override findUnique token check cleanly by guestId lookup
      harness.prisma.guest.findUnique = vi.fn(
        async ({ where }: { where: { sessionTokenHash?: string } }) => {
          const isBob = where.sessionTokenHash?.length ? true : false;
          void isBob;
          return {
            id: 'guest_2',
            username: 'Bob',
            avatar: 'pencil',
            lastSeenAt: new Date(),
          };
        },
      );

      // 1. Unauthenticated request -> 401
      const unauth = await fetch(
        `http://127.0.0.1:${port}/api/rooms/room_m57/rounds/round_m57/submissions/sub_2/retry`,
        { method: 'POST' },
      );
      expect(unauth.status).toBe(401);

      // 2. Non-owner (Alice) trying to retry Bob's submission -> 403
      harness.prisma.guest.findUnique = vi.fn(async () => ({
        id: 'guest_1',
        username: 'Alice',
        avatar: 'brush',
        lastSeenAt: new Date(),
      }));
      const forbidden = await fetch(
        `http://127.0.0.1:${port}/api/rooms/room_m57/rounds/round_m57/submissions/sub_2/retry`,
        {
          method: 'POST',
          headers: {
            Cookie: `${GUEST_SESSION_COOKIE_NAME}=${aliceSession.rawToken}`,
          },
        },
      );
      expect(forbidden.status).toBe(403);

      // 3. Blocked while provider availability restriction is active -> 503
      harness.prisma.guest.findUnique = vi.fn(async () => ({
        id: 'guest_2',
        username: 'Bob',
        avatar: 'pencil',
        lastSeenAt: new Date(),
      }));
      defaultProviderAvailabilityTracker.markUnavailable({
        category: 'QUOTA_EXHAUSTED',
        retryAfterMs: 30_000,
      });
      const blocked = await fetch(
        `http://127.0.0.1:${port}/api/rooms/room_m57/rounds/round_m57/submissions/sub_2/retry`,
        {
          method: 'POST',
          headers: {
            Cookie: `${GUEST_SESSION_COOKIE_NAME}=${bobSession.rawToken}`,
          },
        },
      );
      expect(blocked.status).toBe(503);

      // Reconnect recovery reflects providerAvailable=false & sanitized status
      const recoveryBlocked = await fetch(
        `http://127.0.0.1:${port}/api/rooms/room_m57/recovery`,
        {
          headers: {
            Cookie: `${GUEST_SESSION_COOKIE_NAME}=${bobSession.rawToken}`,
          },
        },
      );
      expect(recoveryBlocked.status).toBe(200);
      const recoveryBody = (await recoveryBlocked.json()) as {
        evaluationStatus: {
          providerAvailable: boolean;
          submissions: Array<{ manualRetryAvailable: boolean }>;
        };
      };
      expect(recoveryBody.evaluationStatus.providerAvailable).toBe(false);
      expect(
        recoveryBody.evaluationStatus.submissions[1]?.manualRetryAvailable,
      ).toBe(false);

      // 4. Clear restriction, issue concurrent manual retries -> one succeeds, one rejected, scores applied once
      defaultProviderAvailabilityTracker.markAvailable();
      const req1 = fetch(
        `http://127.0.0.1:${port}/api/rooms/room_m57/rounds/round_m57/submissions/sub_2/retry`,
        {
          method: 'POST',
          headers: {
            Cookie: `${GUEST_SESSION_COOKIE_NAME}=${bobSession.rawToken}`,
          },
        },
      );
      const req2 = fetch(
        `http://127.0.0.1:${port}/api/rooms/room_m57/rounds/round_m57/submissions/sub_2/retry`,
        {
          method: 'POST',
          headers: {
            Cookie: `${GUEST_SESSION_COOKIE_NAME}=${bobSession.rawToken}`,
          },
        },
      );

      setTimeout(() => releaseRetry(), 20);
      const [res1, res2] = await Promise.all([req1, req2]);
      const statuses = [res1.status, res2.status].sort();
      expect(statuses).toEqual([200, 409]);

      const okRes = res1.status === 200 ? res1 : res2;
      const okBody = (await okRes.json()) as {
        roundResult: { results: Array<{ roundScore: number }> } | null;
      };
      expect(okBody.roundResult).not.toBeNull();
      expect(harness.match.status).toBe('ROUND_RESULT');
      expect(harness.match.playerOneScore).toBe(78);
      expect(harness.match.playerTwoScore).toBe(84);
      expect(judge.evaluateSubmission).toHaveBeenCalledTimes(1);

      const evalStatusEmits = emit.mock.calls.filter(
        (c) => c[0] === SOCKET_EVENTS.EVALUATION_STATUS,
      );
      expect(
        evalStatusEmits.some(
          (c) =>
            (c[1] as { overallStatus: string }).overallStatus === 'PROCESSING',
        ),
      ).toBe(true);

      const roundResultEmits = emit.mock.calls.filter(
        (c) => c[0] === SOCKET_EVENTS.ROUND_RESULT,
      );
      expect(roundResultEmits).toHaveLength(1);
    } finally {
      defaultProviderAvailabilityTracker.markAvailable();
      server.close();
    }
  });

  it('prevents stale in-flight success from clearing a newer restriction and prevents quota cooldown shortening', async () => {
    const tracker = new ProviderAvailabilityTracker();
    const t0 = new Date('2026-12-17T02:00:00.000Z');

    // 1. Quota cooldown shortening check: 120s followed by omitted Retry-After (default 60s)
    tracker.markUnavailable({
      category: 'QUOTA_EXHAUSTED',
      retryAfterMs: 120_000,
      now: t0,
    });
    tracker.markUnavailable({
      category: 'QUOTA_EXHAUSTED',
      retryAfterMs: null,
      now: new Date(t0.getTime() + 1_000),
    });
    // At t0 + 90s, 120s cooldown must still be active
    const at90s = tracker.getStatus(new Date(t0.getTime() + 90_000));
    expect(at90s.available).toBe(false);
    expect(at90s.retryAfterAt).toBe(
      new Date(t0.getTime() + 120_000).toISOString(),
    );

    // 2. Stale in-flight success check: A starts at t0, B fails at t1 > t0, A finishes at t2 > t1
    const tracker2 = new ProviderAvailabilityTracker();
    const harness = createM57Harness();
    harness.evaluations.set('sub_1', {
      ...harness.evaluations.get('sub_1')!,
      status: 'PENDING',
      totalScore: null,
    });

    let currentNow = new Date('2026-12-17T02:10:00.000Z');
    let releaseA!: () => void;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    let markACalled!: () => void;
    const aCalled = new Promise<void>((r) => {
      markACalled = r;
    });

    const service = new EvaluationService();
    const judge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: vi.fn(async (req) => {
        if (req.submission.submissionId === 'sub_1') {
          markACalled();
          await gateA;
          return {
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            score: {
              submissionId: 'sub_1',
              guestId: 'guest_1',
              totalScore: 80,
              breakdown: {
                recognizabilityScore: 32,
                keyFeaturesScore: 24,
                relevanceScore: 12,
                completenessScore: 12,
              },
            },
          };
        }
        throw new JudgeProviderError(
          503,
          'SERVICE_UNAVAILABLE',
          'QUOTA_EXHAUSTED',
          'Quota reached',
          { retryAfterMs: 60_000 },
        );
      }),
      evaluateRound: vi.fn(),
    };

    const reqAPromise = service.evaluateSubmissionAttempt(
      {
        roomId: 'room_m57',
        matchId: 'match_m57',
        roundId: 'round_m57',
        targetWord: 'mountain',
        difficulty: 'medium',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: null,
        },
      },
      {
        prisma: harness.prisma as never,
        drawingJudge: judge,
        providerAvailability: tracker2,
        now: () => currentNow,
      },
    );

    await aCalled;
    currentNow = new Date(currentNow.getTime() + 2_000);
    await service.evaluateSubmissionAttempt(
      {
        roomId: 'room_m57',
        matchId: 'match_m57',
        roundId: 'round_m57',
        targetWord: 'mountain',
        difficulty: 'medium',
        modelId: MODEL_ID,
        rubricVersion: RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          isBlank: false,
          imagePath: null,
        },
      },
      {
        prisma: harness.prisma as never,
        drawingJudge: judge,
        providerAvailability: tracker2,
        claimMode: 'manual_retry',
        now: () => currentNow,
      },
    );
    expect(tracker2.getStatus(currentNow).available).toBe(false);

    currentNow = new Date(currentNow.getTime() + 2_000);
    releaseA();
    const resA = await reqAPromise;
    expect(resA.status).toBe('SUCCEEDED');
    expect(tracker2.getStatus(currentNow).available).toBe(false);
  });

  it('broadcasts PROCESSING before provider resolves on manual retry and handles failed manual retry without altering opponent SUCCEEDED state', async () => {
    defaultProviderAvailabilityTracker.markAvailable();
    const harness = createM57Harness();
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((r) => {
      releaseProvider = r;
    });
    let markProviderStarted!: () => void;
    const providerStarted = new Promise<void>((r) => {
      markProviderStarted = r;
    });

    const failingJudge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: RUBRIC_VERSION,
      evaluateSubmission: vi.fn(async () => {
        markProviderStarted();
        await providerGate;
        throw new JudgeProviderError(
          502,
          'INTERNAL_ERROR',
          'INVALID_RESPONSE',
          'Malformed output',
        );
      }),
      evaluateRound: vi.fn(),
    };

    const emit = vi.fn();
    const io = { to: vi.fn(() => ({ emit })) } as never;
    const app = createApp({
      isProduction: false,
      prisma: harness.prisma as never,
      matchRecoveryService: new MatchRecoveryService(),
      matchRevealService: new MatchRevealService(),
      matchResultService: new MatchResultService(),
      drawingJudge: failingJudge,
      evaluationService: new EvaluationService(),
      getSocketServer: () => io,
    });

    const server: HttpServer = createServer(app);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as AddressInfo).port;

    try {
      const bobSession = await createGuestSession(
        { username: 'Bob', avatar: 'pencil' },
        undefined,
        {
          prisma: {
            guest: {
              create: vi.fn(async () => ({
                id: 'guest_2',
                username: 'Bob',
                avatar: 'pencil',
              })),
            },
          } as never,
        },
      );
      harness.prisma.guest.findUnique = vi.fn(async () => ({
        id: 'guest_2',
        username: 'Bob',
        avatar: 'pencil',
        lastSeenAt: new Date(),
      }));

      const retryPromise = fetch(
        `http://127.0.0.1:${port}/api/rooms/room_m57/rounds/round_m57/submissions/sub_2/retry`,
        {
          method: 'POST',
          headers: {
            Cookie: `${GUEST_SESSION_COOKIE_NAME}=${bobSession.rawToken}`,
          },
        },
      );

      await providerStarted;
      // Opponent must already have received PROCESSING evaluation:status BEFORE provider resolves
      const processingEmits = emit.mock.calls.filter(
        (c) =>
          c[0] === SOCKET_EVENTS.EVALUATION_STATUS &&
          (c[1] as { overallStatus: string }).overallStatus === 'PROCESSING',
      );
      expect(processingEmits).toHaveLength(1);

      releaseProvider();
      const res = await retryPromise;
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        evaluationStatus: {
          overallStatus: string;
          submissions: Array<{
            submissionId: string;
            status: string;
            manualRetryAvailable: boolean;
            retryExhausted: boolean;
          }>;
        };
        roundResult: unknown;
      };
      expect(body.roundResult).toBeNull();
      expect(body.evaluationStatus.overallStatus).toBe('PARTIAL_FAILURE');
      expect(body.evaluationStatus.submissions[0]?.status).toBe('SUCCEEDED');
      expect(body.evaluationStatus.submissions[1]?.status).toBe('FAILED');
      expect(body.evaluationStatus.submissions[1]?.manualRetryAvailable).toBe(
        false,
      );
      expect(body.evaluationStatus.submissions[1]?.retryExhausted).toBe(true);
      expect(harness.match.status).toBe('EVALUATING');
      expect(harness.match.playerOneScore).toBe(0);
      expect(harness.match.playerTwoScore).toBe(0);
    } finally {
      defaultProviderAvailabilityTracker.markAvailable();
      server.close();
    }
  });
});
