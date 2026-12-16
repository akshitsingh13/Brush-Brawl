import {
  MAX_DRAWING_SNAPSHOT_BYTES,
  type DrawingOperation,
} from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  EVALUATION_LEASE_BUFFER_MS,
  EVALUATION_LEASE_DURATION_MS,
} from '../dist/modules/ai-judge/judge.contract.js';
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  NvidiaDrawingJudgeProvider,
} from '../dist/modules/ai-judge/nvidia.provider.js';
import { MatchRecoveryService } from '../dist/modules/match/matchRecovery.service.js';
import { MatchResultService } from '../dist/modules/match/matchResult.service.js';
import { MatchRevealService } from '../dist/modules/match/matchReveal.service.js';
import {
  buildSubmissionArtifactPath,
  PostgresSubmissionArtifactStore,
} from '../dist/modules/match/submissionArtifact.store.js';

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

describe('M5.6B Durable Evaluation & Artifact Foundation', () => {
  it('keeps evaluation lease duration comfortably longer than the fixed NVIDIA request timeout', () => {
    expect(EVALUATION_LEASE_DURATION_MS).toBeGreaterThan(
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    expect(EVALUATION_LEASE_DURATION_MS - DEFAULT_REQUEST_TIMEOUT_MS).toBe(
      EVALUATION_LEASE_BUFFER_MS,
    );
    expect(EVALUATION_LEASE_BUFFER_MS).toBeGreaterThanOrEqual(20_000);
  });

  it('persists and retrieves canonical drawing operations via PostgresSubmissionArtifactStore across restarts while keeping blank submissions valid', async () => {
    const submissions = new Map<
      string,
      {
        id: string;
        roundId: string;
        guestId: string;
        imagePath: string | null;
        operationsJson: unknown;
        isBlank: boolean;
        submittedAt: Date;
        round: { matchId: string; match: { roomId: string } };
      }
    >();

    submissions.set('round_1:guest_1', {
      id: 'sub_1',
      roundId: 'round_1',
      guestId: 'guest_1',
      imagePath: null,
      operationsJson: null,
      isBlank: false,
      submittedAt: new Date('2026-12-16T10:00:00.000Z'),
      round: { matchId: 'match_1', match: { roomId: 'room_1' } },
    });
    submissions.set('round_1:guest_2', {
      id: 'sub_2',
      roundId: 'round_1',
      guestId: 'guest_2',
      imagePath: null,
      operationsJson: null,
      isBlank: true,
      submittedAt: new Date('2026-12-16T10:00:05.000Z'),
      round: { matchId: 'match_1', match: { roomId: 'room_1' } },
    });

    const prisma = {
      drawingSubmission: {
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: { roundId_guestId: { roundId: string; guestId: string } };
          }) => {
            const key = `${where.roundId_guestId.roundId}:${where.roundId_guestId.guestId}`;
            return submissions.get(key) ?? null;
          },
        ),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { roundId: string; guestId: string; imagePath?: string };
            data: { imagePath?: string; operationsJson?: unknown };
          }) => {
            const key = `${where.roundId}:${where.guestId}`;
            const row = submissions.get(key);
            if (
              !row ||
              (where.imagePath !== undefined &&
                row.imagePath !== where.imagePath)
            ) {
              return { count: 0 };
            }
            if (data.imagePath !== undefined) {
              row.imagePath = data.imagePath;
            }
            if (data.operationsJson !== undefined) {
              row.operationsJson = data.operationsJson;
            }
            return { count: 1 };
          },
        ),
      },
    };

    const storeBeforeRestart = new PostgresSubmissionArtifactStore(
      prisma as never,
    );
    const saved = await storeBeforeRestart.saveCanonicalDrawing({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      guestId: 'guest_1',
      operations: [SAMPLE_STROKE],
    });
    expect(saved.imagePath).toBe(
      buildSubmissionArtifactPath('room_1', 'round_1', 'guest_1'),
    );

    // clearAll() on server shutdown must not wipe PostgreSQL artifacts
    storeBeforeRestart.clearAll();

    // Brand-new store instance simulating server restart
    const storeAfterRestart = new PostgresSubmissionArtifactStore(
      prisma as never,
    );
    const restored = await storeAfterRestart.getArtifact(saved.imagePath);
    expect(restored).not.toBeNull();
    expect(restored!.operations).toEqual([SAMPLE_STROKE]);
    expect(restored!.roomId).toBe('room_1');
    expect(restored!.guestId).toBe('guest_1');

    // Blank submission has no artifact payload and returns null
    const blankPath = buildSubmissionArtifactPath(
      'room_1',
      'round_1',
      'guest_2',
    );
    expect(await storeAfterRestart.getArtifact(blankPath)).toBeNull();
  });

  it('persists Round.revealedAt so a fresh MatchRevealService instance restores reveal and artifacts after restart without re-emitting', async () => {
    const room = {
      id: 'room_r1',
      code: 'ABCD23',
      hostId: 'guest_1',
      status: 'EVALUATING',
      joinOpen: false,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: new Date(),
      createdAt: new Date('2026-12-16T09:59:00.000Z'),
      closedAt: null,
      memberships: [
        { guestId: 'guest_1', leftAt: null },
        { guestId: 'guest_2', leftAt: null },
      ],
    };
    const match = {
      id: 'match_r1',
      roomId: 'room_r1',
      status: 'EVALUATING',
      currentRoundNumber: 1,
      playerOneGuestId: 'guest_1',
      playerTwoGuestId: 'guest_2',
      playerOneScore: 0,
      playerTwoScore: 0,
      winnerGuestId: null,
    };
    const round = {
      id: 'round_r1',
      matchId: 'match_r1',
      roundNumber: 1,
      isSuddenDeath: false,
      targetWord: 'cat',
      status: 'ENDED' as const,
      startedAt: new Date('2026-12-16T10:00:00.000Z'),
      endsAt: new Date('2026-12-16T10:01:00.000Z'),
      endedAt: new Date('2026-12-16T10:01:00.000Z'),
      revealedAt: null as Date | null,
    };
    const imagePath = buildSubmissionArtifactPath(
      'room_r1',
      'round_r1',
      'guest_1',
    );
    const submissions = [
      {
        id: 'sub_r1',
        roundId: 'round_r1',
        guestId: 'guest_1',
        imagePath,
        operationsJson: [SAMPLE_STROKE],
        isBlank: false,
        submittedAt: new Date('2026-12-16T10:00:40.000Z'),
      },
      {
        id: 'sub_r2',
        roundId: 'round_r1',
        guestId: 'guest_2',
        imagePath: null,
        operationsJson: null,
        isBlank: true,
        submittedAt: new Date('2026-12-16T10:00:50.000Z'),
      },
    ];

    const prisma = {
      room: {
        findUnique: vi.fn(async () => room),
      },
      roomMembership: {
        findUnique: vi.fn(async () => ({
          roomId: room.id,
          guestId: 'guest_1',
          leftAt: null,
        })),
      },
      match: {
        findUnique: vi.fn(async () => match),
      },
      round: {
        findUnique: vi.fn(async () => ({
          ...round,
          match,
          submissions,
        })),
        findFirst: vi.fn(async () => ({
          ...round,
          match,
          submissions,
        })),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string; revealedAt?: Date | null };
            data: { revealedAt?: Date | null };
          }) => {
            if (where.revealedAt === null && round.revealedAt != null) {
              return { count: 0 };
            }
            round.revealedAt = data.revealedAt ?? null;
            return { count: 1 };
          },
        ),
      },
      drawingSubmission: {
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: { roundId_guestId: { roundId: string; guestId: string } };
          }) => {
            const sub = submissions.find(
              (s) =>
                s.roundId === where.roundId_guestId.roundId &&
                s.guestId === where.roundId_guestId.guestId,
            );
            return sub ? { ...sub, round: { matchId: match.id, match } } : null;
          },
        ),
      },
      $executeRaw: vi.fn(async () => 1),
      $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) =>
        cb(prisma),
      ),
    };

    const artifactStore = new PostgresSubmissionArtifactStore(prisma as never);
    const emit = vi.fn();
    const io = { to: vi.fn(() => ({ emit })) } as never;

    const revealService1 = new MatchRevealService();
    const first = await revealService1.revealRound(
      { roomId: 'room_r1', matchId: 'match_r1', roundId: 'round_r1' },
      { prisma: prisma as never, io, artifactStore },
    );
    expect(first?.alreadyRevealed).toBe(false);
    expect(round.revealedAt).toBeInstanceOf(Date);
    expect(emit).toHaveBeenCalledTimes(1);

    // Simulate restart with fresh MatchRevealService (empty in-memory cache)
    const revealService2 = new MatchRevealService();
    const guest = {
      guestId: 'guest_1',
      username: 'Alice',
      avatar: 'cat',
    };
    const restoredReveal = await revealService2.getRevealedState(
      guest,
      'room_r1',
      'round_r1',
      { prisma: prisma as never },
    );
    expect(restoredReveal).not.toBeNull();
    expect(restoredReveal!.drawings).toHaveLength(2);

    const restoredArtifact = await revealService2.getRevealedArtifact(
      guest,
      'room_r1',
      'round_r1',
      'sub_r1',
      { prisma: prisma as never, artifactStore },
    );
    expect(restoredArtifact.operations).toEqual([SAMPLE_STROKE]);

    // Calling revealRound again after restart returns alreadyRevealed=true and does not re-emit
    const second = await revealService2.revealRound(
      { roomId: 'room_r1', matchId: 'match_r1', roundId: 'round_r1' },
      { prisma: prisma as never, io, artifactStore },
    );
    expect(second?.alreadyRevealed).toBe(true);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('applies round results when both Evaluation rows are already SUCCEEDED while Match is EVALUATING, and prevents double score increments on retry', async () => {
    const room = {
      id: 'room_res1',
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
      id: 'match_res1',
      roomId: 'room_res1',
      status: 'EVALUATING',
      currentRoundNumber: 1,
      playerOneGuestId: 'guest_1',
      playerTwoGuestId: 'guest_2',
      playerOneScore: 0,
      playerTwoScore: 0,
      winnerGuestId: null,
    };
    const round1 = {
      id: 'round_res1',
      matchId: 'match_res1',
      roundNumber: 1,
      isSuddenDeath: false,
      targetWord: 'house',
      status: 'ENDED' as const,
    };
    const evaluations = new Map<
      string,
      {
        submissionId: string;
        status: 'SUCCEEDED';
        totalScore: number;
        evaluatedAt: Date;
      }
    >([
      [
        'sub_res1',
        {
          submissionId: 'sub_res1',
          status: 'SUCCEEDED',
          totalScore: 82,
          evaluatedAt: new Date('2026-12-16T10:02:00.000Z'),
        },
      ],
      [
        'sub_res2',
        {
          submissionId: 'sub_res2',
          status: 'SUCCEEDED',
          totalScore: 67,
          evaluatedAt: new Date('2026-12-16T10:02:01.000Z'),
        },
      ],
    ]);
    const submissions = [
      {
        id: 'sub_res1',
        roundId: 'round_res1',
        guestId: 'guest_1',
        isBlank: false,
      },
      {
        id: 'sub_res2',
        roundId: 'round_res1',
        guestId: 'guest_2',
        isBlank: false,
      },
    ];

    const prisma = {
      room: {
        findUnique: vi.fn(async () => room),
        update: vi.fn(
          async ({
            data,
          }: {
            data: { status?: string; lastActivityAt?: Date };
          }) => {
            if (data.status) room.status = data.status;
            return room;
          },
        ),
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
          ...round1,
          match,
          submissions: submissions.map((s) => ({
            ...s,
            evaluation: evaluations.get(s.id) ?? null,
          })),
        })),
      },
      drawingSubmission: { findUnique: vi.fn(async () => null) },
      evaluation: { upsert: vi.fn() },
      $executeRaw: vi.fn(async () => 1),
      $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) =>
        cb(prisma),
      ),
    };

    const resultService = new MatchResultService();
    const input = {
      roomId: 'room_res1',
      matchId: 'match_res1',
      roundId: 'round_res1',
      modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      rubricVersion: 'v1',
      scores: [
        { submissionId: 'sub_res1', guestId: 'guest_1', totalScore: 82 },
        { submissionId: 'sub_res2', guestId: 'guest_2', totalScore: 67 },
      ],
    };

    // 1. Both Evaluation rows are already SUCCEEDED, Match is EVALUATING -> must apply!
    const applied = await resultService.applyEvaluatedResult(input, {
      prisma: prisma as never,
    });
    expect(applied.alreadyApplied).toBe(false);
    expect(match.status).toBe('ROUND_RESULT');
    expect(room.status).toBe('ROUND_RESULT');
    expect(match.playerOneScore).toBe(82);
    expect(match.playerTwoScore).toBe(67);
    expect(prisma.evaluation.upsert).not.toHaveBeenCalled();

    // 2. Repeated application after ROUND_RESULT -> idempotent, no double increment
    const repeated = await resultService.applyEvaluatedResult(input, {
      prisma: prisma as never,
    });
    expect(repeated.alreadyApplied).toBe(true);
    expect(match.playerOneScore).toBe(82);
    expect(match.playerTwoScore).toBe(67);

    // 3. Prior round after match progressed to round 2 -> still idempotent, no double increment
    match.currentRoundNumber = 2;
    match.status = 'ROUND_ACTIVE';
    room.status = 'ROUND_ACTIVE';
    const priorRoundRetry = await resultService.applyEvaluatedResult(input, {
      prisma: prisma as never,
    });
    expect(priorRoundRetry.alreadyApplied).toBe(true);
    expect(match.playerOneScore).toBe(82);
    expect(match.playerTwoScore).toBe(67);

    // 4. Conflicting scores for already-applied round -> rejected with 409 CONFLICT
    await expect(
      resultService.applyEvaluatedResult(
        {
          ...input,
          scores: [
            { submissionId: 'sub_res1', guestId: 'guest_1', totalScore: 99 },
            { submissionId: 'sub_res2', guestId: 'guest_2', totalScore: 67 },
          ],
        },
        { prisma: prisma as never },
      ),
    ).rejects.toThrow(/Conflicting round result/i);

    // 5. Conflicting scores while Match is EVALUATING with both SUCCEEDED -> 409 CONFLICT
    match.currentRoundNumber = 1;
    match.status = 'EVALUATING';
    room.status = 'EVALUATING';
    await expect(
      resultService.applyEvaluatedResult(
        {
          ...input,
          scores: [
            { submissionId: 'sub_res1', guestId: 'guest_1', totalScore: 55 },
            { submissionId: 'sub_res2', guestId: 'guest_2', totalScore: 67 },
          ],
        },
        { prisma: prisma as never },
      ),
    ).rejects.toThrow(/Conflicting round result/i);

    // 6. Partial evaluation (only one SUCCEEDED) -> 409 CONFLICT, result cannot be applied
    evaluations.delete('sub_res2');
    await expect(
      resultService.applyEvaluatedResult(input, { prisma: prisma as never }),
    ).rejects.toThrow(/Partial evaluation state/i);
  });

  it('recovers reveal and authorized artifacts via MatchRecoveryService when crash occurs after Round.revealedAt commits but before round:reveal emits', async () => {
    const room = {
      id: 'room_crash1',
      code: 'ABCD23',
      hostId: 'guest_1',
      status: 'EVALUATING',
      joinOpen: false,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: new Date(),
      createdAt: new Date('2026-12-16T09:59:00.000Z'),
      closedAt: null,
      memberships: [
        {
          guestId: 'guest_1',
          isReady: true,
          leftAt: null,
          joinedAt: new Date(),
          guest: { id: 'guest_1', username: 'Alice', avatar: 'brush' },
        },
        {
          guestId: 'guest_2',
          isReady: true,
          leftAt: null,
          joinedAt: new Date(),
          guest: { id: 'guest_2', username: 'Bob', avatar: 'pencil' },
        },
      ],
    };
    const match = {
      id: 'match_crash1',
      roomId: 'room_crash1',
      status: 'EVALUATING',
      currentRoundNumber: 1,
      playerOneGuestId: 'guest_1',
      playerTwoGuestId: 'guest_2',
      playerOneScore: 0,
      playerTwoScore: 0,
      winnerGuestId: null,
      startedAt: new Date('2026-12-16T10:00:00.000Z'),
      completedAt: null,
      createdAt: new Date('2026-12-16T10:00:00.000Z'),
    };
    const round = {
      id: 'round_crash1',
      matchId: 'match_crash1',
      roundNumber: 1,
      isSuddenDeath: false,
      targetWord: 'apple',
      status: 'ENDED' as const,
      startedAt: new Date('2026-12-16T10:00:00.000Z'),
      endsAt: new Date('2026-12-16T10:01:00.000Z'),
      endedAt: new Date('2026-12-16T10:01:00.000Z'),
      revealedAt: null as Date | null,
    };
    const imagePath = buildSubmissionArtifactPath(
      'room_crash1',
      'round_crash1',
      'guest_1',
    );
    const submissions = [
      {
        id: 'sub_crash1',
        roundId: 'round_crash1',
        guestId: 'guest_1',
        imagePath,
        operationsJson: [SAMPLE_STROKE],
        isBlank: false,
        submittedAt: new Date('2026-12-16T10:00:30.000Z'),
        evaluation: null,
      },
      {
        id: 'sub_crash2',
        roundId: 'round_crash1',
        guestId: 'guest_2',
        imagePath: null,
        operationsJson: null,
        isBlank: true,
        submittedAt: new Date('2026-12-16T10:00:40.000Z'),
        evaluation: null,
      },
    ];

    const prisma = {
      room: { findUnique: vi.fn(async () => room) },
      roomMembership: {
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: { roomId_guestId: { roomId: string; guestId: string } };
          }) => {
            const m = room.memberships.find(
              (x) => x.guestId === where.roomId_guestId.guestId,
            );
            return m ?? null;
          },
        ),
      },
      match: {
        findFirst: vi.fn(async () => ({
          ...match,
          rounds: [{ ...round, submissions }],
        })),
      },
      round: {
        findUnique: vi.fn(async () => ({
          ...round,
          match,
          submissions,
        })),
        findFirst: vi.fn(async () => ({
          ...round,
          match,
          submissions,
        })),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string; revealedAt?: Date | null };
            data: { revealedAt?: Date | null };
          }) => {
            if (where.revealedAt === null && round.revealedAt != null) {
              return { count: 0 };
            }
            round.revealedAt = data.revealedAt ?? null;
            return { count: 1 };
          },
        ),
      },
      drawingSubmission: {
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: { roundId_guestId: { roundId: string; guestId: string } };
          }) => {
            const sub = submissions.find(
              (s) =>
                s.roundId === where.roundId_guestId.roundId &&
                s.guestId === where.roundId_guestId.guestId,
            );
            return sub ? { ...sub, round: { matchId: match.id, match } } : null;
          },
        ),
      },
      $executeRaw: vi.fn(async () => 1),
      $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) =>
        cb(prisma),
      ),
    };

    const artifactStore = new PostgresSubmissionArtifactStore(prisma as never);
    // Simulate crash right after Round.revealedAt commits, before io.emit runs
    const crashingIo = {
      to: vi.fn(() => ({
        emit: vi.fn(() => {
          throw new Error('simulated process crash before emit');
        }),
      })),
    } as never;

    const revealBeforeCrash = new MatchRevealService();
    await expect(
      revealBeforeCrash.revealRound(
        {
          roomId: 'room_crash1',
          matchId: 'match_crash1',
          roundId: 'round_crash1',
        },
        { prisma: prisma as never, io: crashingIo, artifactStore },
      ),
    ).rejects.toThrow('simulated process crash before emit');
    expect(round.revealedAt).toBeInstanceOf(Date);

    // After restart: fresh MatchRevealService & MatchRecoveryService reconstruct reveal
    const revealAfterRestart = new MatchRevealService();
    const recoveryService = new MatchRecoveryService();
    const guest2 = { guestId: 'guest_2', username: 'Bob', avatar: 'pencil' };
    const snapshot = await recoveryService.getRecoveryState(
      guest2,
      'room_crash1',
      {
        prisma: prisma as never,
        matchRevealService: revealAfterRestart,
        artifactStore,
      },
    );
    expect(snapshot.reveal).not.toBeNull();
    expect(snapshot.reveal!.roundId).toBe('round_crash1');

    // Authorized participant can retrieve opponent's drawing; outsider is blocked
    const artifact = await revealAfterRestart.getRevealedArtifact(
      guest2,
      'room_crash1',
      'round_crash1',
      'sub_crash1',
      { prisma: prisma as never, artifactStore },
    );
    expect(artifact.operations).toEqual([SAMPLE_STROKE]);

    await expect(
      revealAfterRestart.getRevealedArtifact(
        { guestId: 'outsider', username: 'Eve', avatar: 'fox' },
        'room_crash1',
        'round_crash1',
        'sub_crash1',
        { prisma: prisma as never, artifactStore },
      ),
    ).rejects.toThrow(/room/i);
  });

  it('rejects oversized drawing operations on PostgresSubmissionArtifactStore read path', async () => {
    const oversizedPointCount = Math.ceil(MAX_DRAWING_SNAPSHOT_BYTES / 12);
    const oversizedOp = {
      ...SAMPLE_STROKE,
      points: Array.from({ length: oversizedPointCount }, (_, i) => ({
        x: (i % 100) / 100,
        y: (i % 100) / 100,
      })),
    };
    const imagePath = buildSubmissionArtifactPath(
      'room_big',
      'round_big',
      'guest_1',
    );
    const prisma = {
      drawingSubmission: {
        findUnique: vi.fn(async () => ({
          id: 'sub_big',
          roundId: 'round_big',
          guestId: 'guest_1',
          imagePath,
          operationsJson: [oversizedOp],
          isBlank: false,
          submittedAt: new Date(),
          round: { matchId: 'match_big', match: { roomId: 'room_big' } },
        })),
      },
    };

    const store = new PostgresSubmissionArtifactStore(prisma as never);
    expect(await store.getArtifact(imagePath)).toBeNull();
  });

  it('enforces the fixed NVIDIA timeout across response body reading as well as fetch', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    const provider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-test-key',
      timeoutMs: 25,
      artifactStore: {
        saveCanonicalDrawing: vi.fn(),
        getArtifact: vi.fn(async () => ({
          imagePath: 'submissions/r1/rnd1/g1.json',
          roomId: 'r1',
          matchId: 'm1',
          roundId: 'rnd1',
          guestId: 'g1',
          operations: [SAMPLE_STROKE],
          byteSize: 120,
          savedAt: new Date().toISOString(),
        })),
        deleteArtifact: vi.fn(),
      },
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        text: vi.fn(async () => {
          throw abortError;
        }),
      })) as never,
    });

    await expect(
      provider.evaluateRound({
        roomId: 'r1',
        matchId: 'm1',
        roundId: 'rnd1',
        targetWord: 'cat',
        difficulty: 'easy',
        submissions: [
          {
            submissionId: 's1',
            guestId: 'g1',
            isBlank: false,
            imagePath: 'submissions/r1/rnd1/g1.json',
          },
          {
            submissionId: 's2',
            guestId: 'g2',
            isBlank: true,
            imagePath: null,
          },
        ],
      }),
    ).rejects.toMatchObject({
      failureCategory: 'TIMEOUT',
    });
  });
});
