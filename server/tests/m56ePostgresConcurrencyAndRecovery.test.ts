import { randomUUID } from 'node:crypto';
import type { DrawingOperation, GuestIdentity } from '@draw-battle/shared';
import { SOCKET_EVENTS } from '@draw-battle/shared';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { EvaluationService } from '../dist/modules/ai-judge/evaluation.service.js';
import type { DrawingJudge } from '../dist/modules/ai-judge/judge.contract.js';
import { JudgeProviderError } from '../dist/modules/ai-judge/judge.schema.js';
import { defaultProviderAvailabilityTracker } from '../dist/modules/ai-judge/providerAvailability.js';
import { MatchRecoveryService } from '../dist/modules/match/matchRecovery.service.js';
import { MatchResultService } from '../dist/modules/match/matchResult.service.js';
import { MatchRevealService } from '../dist/modules/match/matchReveal.service.js';
import { MatchTimerService } from '../dist/modules/match/matchTimer.service.js';
import {
  buildSubmissionArtifactPath,
  PostgresSubmissionArtifactStore,
} from '../dist/modules/match/submissionArtifact.store.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || '';
const hasTestDatabaseUrl = testDatabaseUrl.length > 0;

function assertSafeTestDatabase(): string {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to run PostgreSQL integration tests when NODE_ENV=production.',
    );
  }
  if (!testDatabaseUrl) {
    throw new Error(
      'TEST_DATABASE_URL must be explicitly set to run PostgreSQL integration tests.',
    );
  }
  const configuredAppDb = process.env.DATABASE_URL?.trim();
  const configuredDirectDb = process.env.DIRECT_URL?.trim();
  if (
    (configuredAppDb && testDatabaseUrl === configuredAppDb) ||
    (configuredDirectDb && testDatabaseUrl === configuredDirectDb)
  ) {
    throw new Error(
      'Refusing to run PostgreSQL integration tests against DATABASE_URL or DIRECT_URL; configure an isolated TEST_DATABASE_URL.',
    );
  }
  return testDatabaseUrl;
}

const MODEL_ID = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const RUBRIC_VERSION = 'v1';

const SAMPLE_OP: DrawingOperation = {
  sequence: 1,
  type: 'stroke',
  tool: 'brush',
  color: '#1F2937',
  size: 8,
  opacity: 1,
  points: [
    { x: 0.2, y: 0.2 },
    { x: 0.7, y: 0.8 },
  ],
};

interface IndependentClientHandle {
  prisma: PrismaClient;
  close: () => Promise<void>;
}

function createIndependentPrismaClient(dbUrl: string): IndependentClientHandle {
  const pool = new Pool({ connectionString: dbUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });
  return {
    prisma,
    close: async () => {
      try {
        await prisma.$disconnect();
      } finally {
        await pool.end();
      }
    },
  };
}

interface FixtureIds {
  roomId: string;
  matchId: string;
  roundId: string;
  guest1Id: string;
  guest2Id: string;
  sub1Id: string;
  sub2Id: string;
  guest1: GuestIdentity;
  guest2: GuestIdentity;
}

async function createMatchFixture(
  prisma: PrismaClient,
  options: {
    revealed?: boolean;
    matchStatus?: 'EVALUATING' | 'ROUND_RESULT';
    now?: Date;
  } = {},
): Promise<FixtureIds> {
  const suffix = randomUUID().slice(0, 8);
  const guest1Id = `pg_m56e_g1_${suffix}`;
  const guest2Id = `pg_m56e_g2_${suffix}`;
  const roomCode = `E${suffix.slice(0, 5).toUpperCase()}`.replace(
    /[01IO]/g,
    '2',
  );
  const now = options.now ?? new Date('2026-12-17T01:00:00.000Z');
  const matchStatus = options.matchStatus ?? 'EVALUATING';

  await prisma.guest.createMany({
    data: [
      {
        id: guest1Id,
        username: `P1_${suffix}`.slice(0, 16),
        avatar: 'brush',
        sessionTokenHash: `m56e_h1_${suffix}_${randomUUID()}`,
      },
      {
        id: guest2Id,
        username: `P2_${suffix}`.slice(0, 16),
        avatar: 'pencil',
        sessionTokenHash: `m56e_h2_${suffix}_${randomUUID()}`,
      },
    ],
  });

  const room = await prisma.room.create({
    data: {
      code: roomCode,
      hostId: guest1Id,
      status: matchStatus,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
    },
  });

  await prisma.roomMembership.createMany({
    data: [
      { roomId: room.id, guestId: guest1Id, isReady: true },
      { roomId: room.id, guestId: guest2Id, isReady: true },
    ],
  });

  const match = await prisma.match.create({
    data: {
      roomId: room.id,
      status: matchStatus,
      currentRoundNumber: 1,
      playerOneGuestId: guest1Id,
      playerTwoGuestId: guest2Id,
      startedAt: now,
    },
  });

  const round = await prisma.round.create({
    data: {
      matchId: match.id,
      roundNumber: 1,
      isSuddenDeath: false,
      targetWord: 'lighthouse',
      status: 'ENDED',
      startedAt: now,
      endsAt: now,
      endedAt: now,
      revealedAt: options.revealed === false ? null : now,
    },
  });

  const sub1 = await prisma.drawingSubmission.create({
    data: {
      roundId: round.id,
      guestId: guest1Id,
      imagePath: buildSubmissionArtifactPath(room.id, round.id, guest1Id),
      operationsJson: [SAMPLE_OP],
      isBlank: false,
      submittedAt: now,
    },
  });

  const sub2 = await prisma.drawingSubmission.create({
    data: {
      roundId: round.id,
      guestId: guest2Id,
      imagePath: buildSubmissionArtifactPath(room.id, round.id, guest2Id),
      operationsJson: [SAMPLE_OP],
      isBlank: false,
      submittedAt: now,
    },
  });

  return {
    roomId: room.id,
    matchId: match.id,
    roundId: round.id,
    guest1Id,
    guest2Id,
    sub1Id: sub1.id,
    sub2Id: sub2.id,
    guest1: {
      guestId: guest1Id,
      username: `P1_${suffix}`.slice(0, 16),
      avatar: 'brush',
    },
    guest2: {
      guestId: guest2Id,
      username: `P2_${suffix}`.slice(0, 16),
      avatar: 'pencil',
    },
  };
}

async function cleanupFixture(
  prisma: PrismaClient,
  fixture: FixtureIds | null,
): Promise<void> {
  if (!fixture) return;
  await prisma.room.delete({ where: { id: fixture.roomId } }).catch(() => {});
  await prisma.guest
    .deleteMany({
      where: { id: { in: [fixture.guest1Id, fixture.guest2Id] } },
    })
    .catch(() => {});
}

describe.skipIf(!hasTestDatabaseUrl)(
  'M5.6E Real PostgreSQL Concurrency, Crash Recovery & Durability',
  () => {
    const clientsToClose: IndependentClientHandle[] = [];

    beforeEach(() => {
      defaultProviderAvailabilityTracker.markAvailable();
    });

    function openClient(): PrismaClient {
      const dbUrl = assertSafeTestDatabase();
      const handle = createIndependentPrismaClient(dbUrl);
      clientsToClose.push(handle);
      return handle.prisma;
    }

    afterAll(async () => {
      while (clientsToClose.length > 0) {
        const handle = clientsToClose.pop();
        if (handle) {
          await handle.close().catch(() => {});
        }
      }
    });

    it('A. enforces atomic evaluation claims on PENDING and expired PROCESSING leases across independent clients', async () => {
      const prismaA = openClient();
      const prismaB = openClient();
      let fixture: FixtureIds | null = null;

      try {
        const t0 = new Date('2026-12-17T01:00:00.000Z');
        fixture = await createMatchFixture(prismaA, { now: t0 });

        const serviceA = new EvaluationService();
        const serviceB = new EvaluationService();
        await serviceA.ensureRoundEvaluations(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
          },
          { prisma: prismaA, now: () => t0 },
        );

        const [claimA, claimB] = await Promise.all([
          serviceA.claimEvaluationAttempt(
            { submissionId: fixture.sub1Id, leaseDurationMs: 30_000 },
            { prisma: prismaA, now: () => t0 },
          ),
          serviceB.claimEvaluationAttempt(
            { submissionId: fixture.sub1Id, leaseDurationMs: 30_000 },
            { prisma: prismaB, now: () => t0 },
          ),
        ]);

        const winners = [claimA, claimB].filter((c) => c.claimed);
        const losers = [claimA, claimB].filter((c) => !c.claimed);
        expect(winners).toHaveLength(1);
        expect(losers).toHaveLength(1);
        expect(losers[0]).toMatchObject({
          claimed: false,
          reason: 'ACTIVE_LEASE',
        });

        const persisted1 = await prismaA.evaluation.findUnique({
          where: { submissionId: fixture.sub1Id },
        });
        expect(persisted1?.status).toBe('PROCESSING');
        expect(persisted1?.attempts).toBe(1);
        expect(persisted1?.attemptToken).toBe(
          winners[0]!.claimed ? winners[0]!.attemptToken : null,
        );

        // Repeat with expired lease
        const tExpired = new Date(t0.getTime() + 31_000);
        const [reclaimA, reclaimB] = await Promise.all([
          serviceA.claimEvaluationAttempt(
            { submissionId: fixture.sub1Id, leaseDurationMs: 30_000 },
            { prisma: prismaA, now: () => tExpired },
          ),
          serviceB.claimEvaluationAttempt(
            { submissionId: fixture.sub1Id, leaseDurationMs: 30_000 },
            { prisma: prismaB, now: () => tExpired },
          ),
        ]);

        const reclaimWinners = [reclaimA, reclaimB].filter((c) => c.claimed);
        const reclaimLosers = [reclaimA, reclaimB].filter((c) => !c.claimed);
        expect(reclaimWinners).toHaveLength(1);
        expect(reclaimLosers).toHaveLength(1);
        expect(reclaimLosers[0]).toMatchObject({
          claimed: false,
          reason: 'ACTIVE_LEASE',
        });

        const persisted2 = await prismaA.evaluation.findUnique({
          where: { submissionId: fixture.sub1Id },
        });
        expect(persisted2?.attempts).toBe(2);
        expect(persisted2?.attemptToken).toBe(
          reclaimWinners[0]!.claimed ? reclaimWinners[0]!.attemptToken : null,
        );
      } finally {
        await cleanupFixture(prismaA, fixture);
      }
    });

    it('B. enforces attempt-token fencing for both stale success and stale failure persistence', async () => {
      const prismaA = openClient();
      const prismaB = openClient();
      let fixture: FixtureIds | null = null;

      try {
        const t0 = new Date('2026-12-17T01:00:00.000Z');
        fixture = await createMatchFixture(prismaA, { now: t0 });
        const serviceA = new EvaluationService();
        const serviceB = new EvaluationService();

        await serviceA.ensureRoundEvaluations(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
          },
          { prisma: prismaA, now: () => t0 },
        );

        // 1. Stale success fenced on sub_1
        let releaseWorkerASuccess!: () => void;
        const workerASuccessGate = new Promise<void>((r) => {
          releaseWorkerASuccess = r;
        });
        let markWorkerACalled!: () => void;
        const workerACalledPromise = new Promise<void>((r) => {
          markWorkerACalled = r;
        });

        const judgeASuccess: DrawingJudge = {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          evaluateSubmission: vi.fn(async (req) => {
            markWorkerACalled();
            await workerASuccessGate;
            return {
              modelId: MODEL_ID,
              rubricVersion: RUBRIC_VERSION,
              score: {
                submissionId: req.submission.submissionId,
                guestId: req.submission.guestId,
                totalScore: 10,
                breakdown: {
                  recognizabilityScore: 4,
                  keyFeaturesScore: 3,
                  relevanceScore: 2,
                  completenessScore: 1,
                },
              },
            };
          }),
          evaluateRound: vi.fn(),
        };

        const workerAPromise = serviceA.evaluateSubmissionAttempt(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            targetWord: 'lighthouse',
            difficulty: 'medium',
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            submission: {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              isBlank: false,
              imagePath: null,
            },
          },
          {
            prisma: prismaA,
            drawingJudge: judgeASuccess,
            leaseDurationMs: 10_000,
            now: () => t0,
          },
        );

        await workerACalledPromise;

        // Lease expires; Worker B reclaims and succeeds with 88
        const tReclaim = new Date(t0.getTime() + 15_000);
        const judgeBSuccess: DrawingJudge = {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          evaluateSubmission: vi.fn(async (req) => ({
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            score: {
              submissionId: req.submission.submissionId,
              guestId: req.submission.guestId,
              totalScore: 88,
              breakdown: {
                recognizabilityScore: 35,
                keyFeaturesScore: 26,
                relevanceScore: 14,
                completenessScore: 13,
              },
            },
          })),
          evaluateRound: vi.fn(),
        };

        const workerBResult = await serviceB.evaluateSubmissionAttempt(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            targetWord: 'lighthouse',
            difficulty: 'medium',
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            submission: {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              isBlank: false,
              imagePath: null,
            },
          },
          {
            prisma: prismaB,
            drawingJudge: judgeBSuccess,
            leaseDurationMs: 10_000,
            now: () => tReclaim,
          },
        );
        expect(workerBResult.status).toBe('SUCCEEDED');

        releaseWorkerASuccess();
        const workerAResult = await workerAPromise;
        expect(workerAResult.status).toBe('STALE_ATTEMPT_FENCED');

        const persistedSub1 = await prismaA.evaluation.findUnique({
          where: { submissionId: fixture.sub1Id },
        });
        expect(persistedSub1?.status).toBe('SUCCEEDED');
        expect(persistedSub1?.totalScore).toBe(88);

        // 2. Stale failure fenced on sub_2
        let releaseWorkerAFail!: () => void;
        const workerAFailGate = new Promise<void>((r) => {
          releaseWorkerAFail = r;
        });
        let markWorkerAFailCalled!: () => void;
        const workerAFailCalledPromise = new Promise<void>((r) => {
          markWorkerAFailCalled = r;
        });

        const judgeAFail: DrawingJudge = {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          evaluateSubmission: vi.fn(async () => {
            markWorkerAFailCalled();
            await workerAFailGate;
            throw new JudgeProviderError(
              503,
              'INTERNAL_ERROR',
              'PROVIDER_UNAVAILABLE',
              'Stale worker failure',
            );
          }),
          evaluateRound: vi.fn(),
        };

        const workerAFailPromise = serviceA.evaluateSubmissionAttempt(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            targetWord: 'lighthouse',
            difficulty: 'medium',
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            submission: {
              submissionId: fixture.sub2Id,
              guestId: fixture.guest2Id,
              isBlank: false,
              imagePath: null,
            },
          },
          {
            prisma: prismaA,
            drawingJudge: judgeAFail,
            leaseDurationMs: 10_000,
            now: () => t0,
          },
        );
        await workerAFailCalledPromise;

        const reclaimB = await serviceB.claimEvaluationAttempt(
          { submissionId: fixture.sub2Id, leaseDurationMs: 30_000 },
          { prisma: prismaB, now: () => tReclaim },
        );
        expect(reclaimB.claimed).toBe(true);

        releaseWorkerAFail();
        const staleFailResult = await workerAFailPromise;
        expect(staleFailResult.status).toBe('STALE_ATTEMPT_FENCED');

        const persistedSub2 = await prismaA.evaluation.findUnique({
          where: { submissionId: fixture.sub2Id },
        });
        expect(persistedSub2?.status).toBe('PROCESSING');
        expect(persistedSub2?.attemptToken).toBe(
          reclaimB.claimed ? reclaimB.attemptToken : null,
        );
        expect(persistedSub2?.failureCategory).toBeNull();
      } finally {
        await cleanupFixture(prismaA, fixture);
      }
    });

    it('C. handles concurrent evaluation recovery across independent service instances without duplicate work and preserves partial success', async () => {
      const prismaA = openClient();
      const prismaB = openClient();
      let fixture: FixtureIds | null = null;

      try {
        const t0 = new Date('2026-12-17T01:00:00.000Z');
        fixture = await createMatchFixture(prismaA, { now: t0 });
        const serviceA = new EvaluationService();
        const serviceB = new EvaluationService();

        await serviceA.ensureRoundEvaluations(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
          },
          { prisma: prismaA, now: () => t0 },
        );

        let releaseSub1!: () => void;
        const sub1Gate = new Promise<void>((r) => {
          releaseSub1 = r;
        });
        let sub1Calls = 0;
        let sub2Calls = 0;

        const judge: DrawingJudge = {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          evaluateSubmission: vi.fn(async (req) => {
            if (req.submission.submissionId === fixture!.sub1Id) {
              sub1Calls += 1;
              await sub1Gate;
              return {
                modelId: MODEL_ID,
                rubricVersion: RUBRIC_VERSION,
                score: {
                  submissionId: req.submission.submissionId,
                  guestId: req.submission.guestId,
                  totalScore: 77,
                  breakdown: {
                    recognizabilityScore: 30,
                    keyFeaturesScore: 22,
                    relevanceScore: 13,
                    completenessScore: 12,
                  },
                },
              };
            }
            sub2Calls += 1;
            throw new JudgeProviderError(
              429,
              'RATE_LIMITED',
              'RATE_LIMITED',
              'Rate limited on sub2',
            );
          }),
          evaluateRound: vi.fn(),
        };

        const req = {
          roomId: fixture.roomId,
          matchId: fixture.matchId,
          roundId: fixture.roundId,
          targetWord: 'lighthouse',
          difficulty: 'medium' as const,
          submissions: [
            {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              isBlank: false,
              imagePath: null,
            },
            {
              submissionId: fixture.sub2Id,
              guestId: fixture.guest2Id,
              isBlank: false,
              imagePath: null,
            },
          ] as const,
        };

        const runA = serviceA.evaluateRoundSubmissions(req, {
          prisma: prismaA,
          drawingJudge: judge,
          leaseDurationMs: 30_000,
          now: () => t0,
        });
        const runB = serviceB.evaluateRoundSubmissions(req, {
          prisma: prismaB,
          drawingJudge: judge,
          leaseDurationMs: 30_000,
          now: () => t0,
        });

        setTimeout(() => releaseSub1(), 25);
        await Promise.all([runA, runB]);

        expect(sub1Calls).toBe(1);
        expect(sub2Calls).toBe(1);

        const persistedSub1 = await prismaA.evaluation.findUnique({
          where: { submissionId: fixture.sub1Id },
        });
        const persistedSub2 = await prismaA.evaluation.findUnique({
          where: { submissionId: fixture.sub2Id },
        });
        expect(persistedSub1?.status).toBe('SUCCEEDED');
        expect(persistedSub1?.totalScore).toBe(77);
        expect(persistedSub2?.status).toBe('FAILED');
        expect(persistedSub2?.failureCategory).toBe('RATE_LIMITED');

        // Subsequent recovery must not re-invoke judge for already-SUCCEEDED sub1
        const tLater = new Date(t0.getTime() + 6_000);
        const judgeLater: DrawingJudge = {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          evaluateSubmission: vi.fn(async (r) => ({
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            score: {
              submissionId: r.submission.submissionId,
              guestId: r.submission.guestId,
              totalScore: 65,
              breakdown: {
                recognizabilityScore: 25,
                keyFeaturesScore: 20,
                relevanceScore: 10,
                completenessScore: 10,
              },
            },
          })),
          evaluateRound: vi.fn(),
        };

        const serviceC = new EvaluationService();
        const recovered = await serviceC.evaluateRoundSubmissions(req, {
          prisma: prismaA,
          drawingJudge: judgeLater,
          enableAutomaticRetries: true,
          now: () => tLater,
          sleep: async () => {},
        });
        expect(judgeLater.evaluateSubmission).toHaveBeenCalledTimes(1);
        expect(recovered.results[0]?.status).toBe('SUCCEEDED');
        expect(recovered.results[1]?.status).toBe('SUCCEEDED');
      } finally {
        await cleanupFixture(prismaA, fixture);
      }
    });

    it('D. persists retry state across restarts, enforces retry deadlines, and enforces attempt limits after restart', async () => {
      const prisma1 = openClient();
      const prisma2 = openClient();
      let fixture: FixtureIds | null = null;

      try {
        const t0 = new Date('2026-12-17T01:00:00.000Z');
        fixture = await createMatchFixture(prisma1, { now: t0 });
        const service1 = new EvaluationService();

        await service1.ensureRoundEvaluations(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
          },
          { prisma: prisma1, now: () => t0 },
        );

        const failJudge: DrawingJudge = {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          evaluateSubmission: vi.fn(async () => {
            throw new JudgeProviderError(
              429,
              'RATE_LIMITED',
              'RATE_LIMITED',
              '429 rate limited',
            );
          }),
          evaluateRound: vi.fn(),
        };

        const attempt1 = await service1.evaluateSubmissionAttempt(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            targetWord: 'lighthouse',
            difficulty: 'medium',
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            submission: {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              isBlank: false,
              imagePath: null,
            },
          },
          {
            prisma: prisma1,
            drawingJudge: failJudge,
            enableAutomaticRetries: false,
            now: () => t0,
          },
        );
        expect(attempt1.status).toBe('FAILED');

        // Reconstruct fresh service + fresh PrismaClient (simulating restart)
        const service2 = new EvaluationService();
        const persisted = await prisma2.evaluation.findUnique({
          where: { submissionId: fixture.sub1Id },
        });
        expect(persisted?.attempts).toBe(1);
        expect(persisted?.failureCategory).toBe('RATE_LIMITED');
        expect(persisted?.isRetryable).toBe(true);
        expect(persisted?.lastAttemptAt?.getTime()).toBe(t0.getTime());

        // Before 5s deadline (t0 + 2s): auto_retry claim must NOT call provider
        const beforeDeadline = new Date(t0.getTime() + 2_000);
        const earlyAttempt = await service2.evaluateSubmissionAttempt(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            targetWord: 'lighthouse',
            difficulty: 'medium',
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            submission: {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              isBlank: false,
              imagePath: null,
            },
          },
          {
            prisma: prisma2,
            drawingJudge: failJudge,
            claimMode: 'auto_retry',
            enableAutomaticRetries: false,
            now: () => beforeDeadline,
          },
        );
        expect(earlyAttempt.status).toBe('FAILED');
        expect(failJudge.evaluateSubmission).toHaveBeenCalledTimes(1);

        // After 5s deadline (t0 + 5s): claim succeeds and attempts -> 2
        const atDeadline = new Date(t0.getTime() + 5_000);
        const attempt2 = await service2.evaluateSubmissionAttempt(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            targetWord: 'lighthouse',
            difficulty: 'medium',
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            submission: {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              isBlank: false,
              imagePath: null,
            },
          },
          {
            prisma: prisma2,
            drawingJudge: failJudge,
            claimMode: 'auto_retry',
            enableAutomaticRetries: false,
            now: () => atDeadline,
          },
        );
        expect(attempt2.status).toBe('FAILED');
        expect(failJudge.evaluateSubmission).toHaveBeenCalledTimes(2);

        // After 10s second backoff (t0 + 15s): attempt 3 -> max automatic attempts reached
        const atSecondDeadline = new Date(atDeadline.getTime() + 10_000);
        await service2.evaluateSubmissionAttempt(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            targetWord: 'lighthouse',
            difficulty: 'medium',
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            submission: {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              isBlank: false,
              imagePath: null,
            },
          },
          {
            prisma: prisma2,
            drawingJudge: failJudge,
            claimMode: 'auto_retry',
            enableAutomaticRetries: false,
            now: () => atSecondDeadline,
          },
        );
        expect(failJudge.evaluateSubmission).toHaveBeenCalledTimes(3);

        // 4th automatic attempt after restart must be refused (limit=3)
        const farLater = new Date(atSecondDeadline.getTime() + 60_000);
        const attempt4 = await service2.evaluateSubmissionAttempt(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            targetWord: 'lighthouse',
            difficulty: 'medium',
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            submission: {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              isBlank: false,
              imagePath: null,
            },
          },
          {
            prisma: prisma2,
            drawingJudge: failJudge,
            claimMode: 'auto_retry',
            enableAutomaticRetries: false,
            now: () => farLater,
          },
        );
        expect(attempt4.status).toBe('FAILED');
        expect(failJudge.evaluateSubmission).toHaveBeenCalledTimes(3);
      } finally {
        await cleanupFixture(prisma1, fixture);
      }
    });

    it('E. enforces manual retry concurrency, single-batch limit, and ownership authorization against PostgreSQL', async () => {
      const prismaA = openClient();
      const prismaB = openClient();
      let fixture: FixtureIds | null = null;

      try {
        const t0 = new Date('2026-12-17T01:00:00.000Z');
        fixture = await createMatchFixture(prismaA, { now: t0 });
        const serviceA = new EvaluationService();
        const serviceB = new EvaluationService();

        await serviceA.ensureRoundEvaluations(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
          },
          { prisma: prismaA, now: () => t0 },
        );

        await prismaA.evaluation.update({
          where: { submissionId: fixture.sub1Id },
          data: {
            status: 'FAILED',
            attempts: 3,
            manualRetryBatchesUsed: 0,
            failureCategory: 'PROVIDER_UNAVAILABLE',
            isRetryable: true,
            lastAttemptAt: t0,
          },
        });

        // Non-owner guest must be rejected with 403 FORBIDDEN
        const dummyJudge: DrawingJudge = {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          evaluateSubmission: vi.fn(async (req) => ({
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            score: {
              submissionId: req.submission.submissionId,
              guestId: req.submission.guestId,
              totalScore: 71,
              breakdown: {
                recognizabilityScore: 28,
                keyFeaturesScore: 21,
                relevanceScore: 12,
                completenessScore: 10,
              },
            },
          })),
          evaluateRound: vi.fn(),
        };

        await expect(
          serviceA.retrySubmissionManually(
            fixture.guest2,
            {
              roomId: fixture.roomId,
              matchId: fixture.matchId,
              roundId: fixture.roundId,
              submissionId: fixture.sub1Id,
            },
            { prisma: prismaA, drawingJudge: dummyJudge },
          ),
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

        // Concurrent manual retry requests: only one may grant the batch
        const [resA, resB] = await Promise.allSettled([
          serviceA.retrySubmissionManually(
            fixture.guest1,
            {
              roomId: fixture.roomId,
              matchId: fixture.matchId,
              roundId: fixture.roundId,
              submissionId: fixture.sub1Id,
            },
            { prisma: prismaA, drawingJudge: dummyJudge, now: () => t0 },
          ),
          serviceB.retrySubmissionManually(
            fixture.guest1,
            {
              roomId: fixture.roomId,
              matchId: fixture.matchId,
              roundId: fixture.roundId,
              submissionId: fixture.sub1Id,
            },
            { prisma: prismaB, drawingJudge: dummyJudge, now: () => t0 },
          ),
        ]);

        const succeededCount = [resA, resB].filter(
          (r) => r.status === 'fulfilled' && r.value.status === 'SUCCEEDED',
        ).length;
        expect(succeededCount).toBe(1);
        expect(dummyJudge.evaluateSubmission).toHaveBeenCalledTimes(1);

        const persisted = await prismaA.evaluation.findUnique({
          where: { submissionId: fixture.sub1Id },
        });
        expect(persisted?.status).toBe('SUCCEEDED');
        expect(persisted?.attempts).toBe(4);
        expect(persisted?.manualRetryBatchesUsed).toBe(1);
      } finally {
        await cleanupFixture(prismaA, fixture);
      }
    });

    it('4. recovers all crash/restart scenarios from durable PostgreSQL state without duplicate reveals or AI calls', async () => {
      const prisma1 = openClient();
      const prisma2 = openClient();
      let fixture: FixtureIds | null = null;

      try {
        const t0 = new Date('2026-12-17T01:00:00.000Z');
        fixture = await createMatchFixture(prisma1, { now: t0 });
        const evalService1 = new EvaluationService();

        await evalService1.ensureRoundEvaluations(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
          },
          { prisma: prisma1, now: () => t0 },
        );

        // Scenario: sub1 SUCCEEDED before crash; sub2 crashed mid-PROCESSING with expired lease
        await prisma1.evaluation.update({
          where: { submissionId: fixture.sub1Id },
          data: {
            status: 'SUCCEEDED',
            attempts: 1,
            recognizabilityScore: 32,
            keyFeaturesScore: 24,
            relevanceScore: 12,
            completenessScore: 12,
            totalScore: 80,
            evaluatedAt: t0,
            lastAttemptAt: t0,
          },
        });
        await prisma1.evaluation.update({
          where: { submissionId: fixture.sub2Id },
          data: {
            status: 'PROCESSING',
            attempts: 1,
            attemptToken: 'crashed_tok',
            processingStartedAt: t0,
            leaseExpiresAt: new Date(t0.getTime() + 10_000),
            lastAttemptAt: t0,
          },
        });

        const emit = vi.fn();
        const io = { to: vi.fn(() => ({ emit })) } as never;

        // First: before lease expires (t0 + 5s), active lease must NOT be stolen
        const recoveryBeforeExpiry = new MatchRecoveryService();
        const judgeMock: DrawingJudge = {
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          evaluateSubmission: vi.fn(async (req) => ({
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
            score: {
              submissionId: req.submission.submissionId,
              guestId: req.submission.guestId,
              totalScore: 70,
              breakdown: {
                recognizabilityScore: 28,
                keyFeaturesScore: 20,
                relevanceScore: 11,
                completenessScore: 11,
              },
            },
          })),
          evaluateRound: vi.fn(),
        };

        await recoveryBeforeExpiry.recoverActiveMatchesOnStartup({
          prisma: prisma2,
          io,
          artifactStore: new PostgresSubmissionArtifactStore(prisma2),
          matchTimerService: new MatchTimerService(),
          matchRevealService: new MatchRevealService(),
          matchResultService: new MatchResultService(),
          evaluationService: new EvaluationService(),
          drawingJudge: judgeMock,
          now: () => new Date(t0.getTime() + 5_000),
        });
        expect(judgeMock.evaluateSubmission).not.toHaveBeenCalled();

        // After lease expires (t0 + 15s): fresh MatchRecoveryService reclaims sub2 only, reuses sub1, applies result
        const recoveryAfterExpiry = new MatchRecoveryService();
        await recoveryAfterExpiry.recoverActiveMatchesOnStartup({
          prisma: prisma2,
          io,
          artifactStore: new PostgresSubmissionArtifactStore(prisma2),
          matchTimerService: new MatchTimerService(),
          matchRevealService: new MatchRevealService(),
          matchResultService: new MatchResultService(),
          evaluationService: new EvaluationService(),
          drawingJudge: judgeMock,
          now: () => new Date(t0.getTime() + 15_000),
        });

        expect(judgeMock.evaluateSubmission).toHaveBeenCalledTimes(1);
        const matchAfter = await prisma2.match.findUnique({
          where: { id: fixture.matchId },
        });
        expect(matchAfter?.status).toBe('ROUND_RESULT');
        expect(matchAfter?.playerOneScore).toBe(80);
        expect(matchAfter?.playerTwoScore).toBe(70);

        // Must NOT re-emit round:reveal on already-revealed round
        const revealEmits = emit.mock.calls.filter(
          (c) => c[0] === SOCKET_EVENTS.ROUND_REVEAL,
        );
        expect(revealEmits).toHaveLength(0);

        // Repeated reconnect / startup recovery after ROUND_RESULT must be idempotent
        const reconnectSnap = await new MatchRecoveryService().getRecoveryState(
          fixture.guest1,
          fixture.roomId,
          {
            prisma: prisma2,
            io,
            artifactStore: new PostgresSubmissionArtifactStore(prisma2),
            matchTimerService: new MatchTimerService(),
            matchRevealService: new MatchRevealService(),
            matchResultService: new MatchResultService(),
            evaluationService: new EvaluationService(),
            drawingJudge: judgeMock,
            now: () => new Date(t0.getTime() + 20_000),
          },
        );
        expect(reconnectSnap.room.status).toBe('ROUND_RESULT');
        expect(judgeMock.evaluateSubmission).toHaveBeenCalledTimes(1);
        const matchFinal = await prisma2.match.findUnique({
          where: { id: fixture.matchId },
        });
        expect(matchFinal?.playerOneScore).toBe(80);
        expect(matchFinal?.playerTwoScore).toBe(70);
      } finally {
        await cleanupFixture(prisma1, fixture);
      }
    });

    it('5. enforces real PostgreSQL row-locked MatchResultService idempotency across concurrent calls and rejects conflicts', async () => {
      const prismaA = openClient();
      const prismaB = openClient();
      let fixture: FixtureIds | null = null;

      try {
        const t0 = new Date('2026-12-17T01:00:00.000Z');
        fixture = await createMatchFixture(prismaA, { now: t0 });
        const evalService = new EvaluationService();

        await evalService.ensureRoundEvaluations(
          {
            roomId: fixture.roomId,
            matchId: fixture.matchId,
            roundId: fixture.roundId,
            modelId: MODEL_ID,
            rubricVersion: RUBRIC_VERSION,
          },
          { prisma: prismaA, now: () => t0 },
        );

        await prismaA.evaluation.update({
          where: { submissionId: fixture.sub1Id },
          data: {
            status: 'SUCCEEDED',
            attempts: 1,
            recognizabilityScore: 34,
            keyFeaturesScore: 24,
            relevanceScore: 13,
            completenessScore: 13,
            totalScore: 84,
            evaluatedAt: t0,
            lastAttemptAt: t0,
          },
        });
        await prismaA.evaluation.update({
          where: { submissionId: fixture.sub2Id },
          data: {
            status: 'SUCCEEDED',
            attempts: 1,
            recognizabilityScore: 28,
            keyFeaturesScore: 20,
            relevanceScore: 11,
            completenessScore: 11,
            totalScore: 70,
            evaluatedAt: t0,
            lastAttemptAt: t0,
          },
        });

        const input = {
          roomId: fixture.roomId,
          matchId: fixture.matchId,
          roundId: fixture.roundId,
          modelId: MODEL_ID,
          rubricVersion: RUBRIC_VERSION,
          scores: [
            {
              submissionId: fixture.sub1Id,
              guestId: fixture.guest1Id,
              totalScore: 84,
              breakdown: {
                recognizabilityScore: 34,
                keyFeaturesScore: 24,
                relevanceScore: 13,
                completenessScore: 13,
              },
            },
            {
              submissionId: fixture.sub2Id,
              guestId: fixture.guest2Id,
              totalScore: 70,
              breakdown: {
                recognizabilityScore: 28,
                keyFeaturesScore: 20,
                relevanceScore: 11,
                completenessScore: 11,
              },
            },
          ],
        };

        // Independent MatchTimerService instances so PostgreSQL SELECT FOR UPDATE is the real concurrency lock
        const resultServiceA = new MatchResultService();
        const resultServiceB = new MatchResultService();
        const timerA = new MatchTimerService();
        const timerB = new MatchTimerService();

        const [applyA, applyB] = await Promise.all([
          resultServiceA.applyEvaluatedResult(input, {
            prisma: prismaA,
            matchTimerService: timerA,
            now: () => t0,
          }),
          resultServiceB.applyEvaluatedResult(input, {
            prisma: prismaB,
            matchTimerService: timerB,
            now: () => t0,
          }),
        ]);

        const freshApplies = [applyA, applyB].filter((a) => !a.alreadyApplied);
        const idempotentApplies = [applyA, applyB].filter(
          (a) => a.alreadyApplied,
        );
        expect(freshApplies).toHaveLength(1);
        expect(idempotentApplies).toHaveLength(1);

        const persistedMatch = await prismaA.match.findUnique({
          where: { id: fixture.matchId },
        });
        expect(persistedMatch?.status).toBe('ROUND_RESULT');
        expect(persistedMatch?.playerOneScore).toBe(84);
        expect(persistedMatch?.playerTwoScore).toBe(70);

        // Conflicting score payload for the same round must be rejected with 409 CONFLICT
        await expect(
          resultServiceA.applyEvaluatedResult(
            {
              ...input,
              scores: [
                {
                  ...input.scores[0]!,
                  totalScore: 99,
                  breakdown: {
                    recognizabilityScore: 40,
                    keyFeaturesScore: 29,
                    relevanceScore: 15,
                    completenessScore: 15,
                  },
                },
                input.scores[1]!,
              ],
            },
            { prisma: prismaA, matchTimerService: timerA, now: () => t0 },
          ),
        ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
      } finally {
        await cleanupFixture(prismaA, fixture);
      }
    });
  },
);
