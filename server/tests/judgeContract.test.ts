import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  evaluationBreakdownInputSchema as contractBreakdownSchema,
  evaluationResultInputSchema as contractResultSchema,
  type DrawingJudge,
  type EvaluationResultInput,
} from '../dist/modules/ai-judge/judge.contract.js';
import {
  evaluationBreakdownInputSchema as matchBreakdownSchema,
  evaluationResultInputSchema as matchResultSchema,
  type MatchResultService,
} from '../dist/modules/match/matchResult.service.js';
import {
  evaluateRevealedRoundWithJudge,
  toJudgeEvaluationRequest,
  type EvaluationHandoffContext,
} from '../dist/modules/match/matchReveal.service.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';

function makeHandoffContext(): EvaluationHandoffContext {
  const revealedAt = new Date('2026-12-08T12:00:00.000Z');
  return {
    roomId: 'room_1',
    matchId: 'match_1',
    roundId: 'round_1',
    roundNumber: 1,
    isSuddenDeath: false,
    targetWord: 'lighthouse',
    difficulty: 'medium',
    revealedAt,
    submissions: [
      {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        isBlank: false,
        imagePath: 'submissions/room_1/round_1/guest_1.json',
        submittedAt: revealedAt,
      },
      {
        submissionId: 'sub_2',
        guestId: 'guest_2',
        isBlank: true,
        imagePath: null,
        submittedAt: revealedAt,
      },
    ],
    artifactStore: new InMemorySubmissionArtifactStore(),
  };
}

describe('M5.1 Provider-Independent Judge Contract', () => {
  it('keeps match modules and judge.contract.ts free of concrete AI provider or SDK imports', () => {
    const matchDir = join(process.cwd(), 'server/src/modules/match');
    const files = readdirSync(matchDir)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => join(matchDir, name));
    files.push(
      join(process.cwd(), 'server/src/modules/ai-judge/judge.contract.ts'),
    );

    for (const filePath of files) {
      const content = readFileSync(filePath, 'utf8');
      expect(content).not.toMatch(/from\s+['"][^'"]*gemini/i);
      expect(content).not.toMatch(/from\s+['"]@google\/genai/i);
      expect(content).not.toMatch(/from\s+['"]openai/i);
    }
  });

  it('shares a single evaluation schema definition between judge.contract and matchResult.service', () => {
    expect(matchBreakdownSchema).toBe(contractBreakdownSchema);
    expect(matchResultSchema).toBe(contractResultSchema);
  });

  it('projects EvaluationHandoffContext onto JudgeEvaluationRequest without match-internal fields', () => {
    const request = toJudgeEvaluationRequest(makeHandoffContext());

    expect(request).toEqual({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'lighthouse',
      difficulty: 'medium',
      submissions: [
        {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: 'submissions/room_1/round_1/guest_1.json',
        },
        {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          isBlank: true,
          imagePath: null,
        },
      ],
    });
    expect('artifactStore' in request).toBe(false);
    expect('roundNumber' in request).toBe(false);
    expect('isSuddenDeath' in request).toBe(false);
  });

  it('injects an abstract DrawingJudge test double and forwards persisted scores to MatchResultService.applyEvaluatedResult', async () => {
    const handoff = makeHandoffContext();
    const evaluations = new Map<string, Record<string, unknown>>();
    const mockPrisma = {
      round: {
        findUnique: vi.fn(async () => ({
          id: 'round_1',
          matchId: 'match_1',
          status: 'ENDED',
          match: {
            id: 'match_1',
            roomId: 'room_1',
            status: 'EVALUATING',
            playerOneGuestId: 'guest_1',
            playerTwoGuestId: 'guest_2',
          },
          submissions: handoff.submissions.map((s) => ({
            id: s.submissionId,
            roundId: 'round_1',
            guestId: s.guestId,
            evaluation: evaluations.get(s.submissionId) ?? null,
          })),
        })),
      },
      evaluation: {
        createMany: vi.fn(
          async ({ data }: { data: Array<Record<string, unknown>> }) => {
            let count = 0;
            for (const item of data) {
              const subId = item.submissionId as string;
              if (!evaluations.has(subId)) {
                evaluations.set(subId, { id: `eval_${subId}`, ...item });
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
              .filter(Boolean),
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
            if (where.attemptToken && row.attemptToken !== where.attemptToken)
              return { count: 0 };
            Object.assign(row, {
              ...data,
              attempts:
                typeof data.attempts === 'object' &&
                data.attempts !== null &&
                'increment' in data.attempts
                  ? (row.attempts as number) +
                    (data.attempts as { increment: number }).increment
                  : row.attempts,
            });
            return { count: 1 };
          },
        ),
      },
      $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) =>
        cb(mockPrisma),
      ),
    };

    const expectedResult: EvaluationResultInput = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      modelId: 'test-judge-model',
      rubricVersion: 'v1',
      scores: [
        {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          totalScore: 82,
          breakdown: {
            recognizabilityScore: 34,
            keyFeaturesScore: 24,
            relevanceScore: 12,
            completenessScore: 12,
          },
        },
        {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          totalScore: 0,
          breakdown: {
            recognizabilityScore: 0,
            keyFeaturesScore: 0,
            relevanceScore: 0,
            completenessScore: 0,
          },
        },
      ],
    };

    const evaluateSubmission = vi.fn(async () => ({
      modelId: 'test-judge-model',
      rubricVersion: 'v1',
      score: expectedResult.scores[0],
    }));
    const judge: DrawingJudge = {
      modelId: 'test-judge-model',
      rubricVersion: 'v1',
      evaluateSubmission,
      evaluateRound: vi.fn(),
    };
    const applyEvaluatedResult = vi.fn(async () => null);
    const mockResultService = {
      applyEvaluatedResult,
    } as unknown as MatchResultService;

    await evaluateRevealedRoundWithJudge(handoff, {
      prisma: mockPrisma as never,
      drawingJudge: judge,
      matchResultService: mockResultService,
    });

    expect(evaluateSubmission).toHaveBeenCalledTimes(1);
    expect(applyEvaluatedResult).toHaveBeenCalledTimes(1);
    expect(applyEvaluatedResult).toHaveBeenCalledWith(expectedResult, {
      prisma: mockPrisma,
    });
  });

  it('persists judge failure without fabricating scores or calling applyEvaluatedResult', async () => {
    const handoff = makeHandoffContext();
    const evaluations = new Map<string, Record<string, unknown>>();
    const mockPrisma = {
      round: {
        findUnique: vi.fn(async () => ({
          id: 'round_1',
          matchId: 'match_1',
          status: 'ENDED',
          match: {
            id: 'match_1',
            roomId: 'room_1',
            status: 'EVALUATING',
            playerOneGuestId: 'guest_1',
            playerTwoGuestId: 'guest_2',
          },
          submissions: handoff.submissions.map((s) => ({
            id: s.submissionId,
            roundId: 'round_1',
            guestId: s.guestId,
            evaluation: evaluations.get(s.submissionId) ?? null,
          })),
        })),
      },
      evaluation: {
        createMany: vi.fn(
          async ({ data }: { data: Array<Record<string, unknown>> }) => {
            let count = 0;
            for (const item of data) {
              const subId = item.submissionId as string;
              if (!evaluations.has(subId)) {
                evaluations.set(subId, { id: `eval_${subId}`, ...item });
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
              .filter(Boolean),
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
            if (where.attemptToken && row.attemptToken !== where.attemptToken)
              return { count: 0 };
            Object.assign(row, {
              ...data,
              attempts:
                typeof data.attempts === 'object' &&
                data.attempts !== null &&
                'increment' in data.attempts
                  ? (row.attempts as number) +
                    (data.attempts as { increment: number }).increment
                  : row.attempts,
            });
            return { count: 1 };
          },
        ),
      },
      $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) =>
        cb(mockPrisma),
      ),
    };

    const judge: DrawingJudge = {
      modelId: 'test-judge-model',
      rubricVersion: 'v1',
      evaluateSubmission: vi.fn(async () => {
        throw new Error('Judge unavailable');
      }),
      evaluateRound: vi.fn(),
    };
    const applyEvaluatedResult = vi.fn(async () => null);
    const mockResultService = {
      applyEvaluatedResult,
    } as unknown as MatchResultService;

    const outcome = await evaluateRevealedRoundWithJudge(handoff, {
      prisma: mockPrisma as never,
      drawingJudge: judge,
      matchResultService: mockResultService,
    });

    expect(outcome.appliedResult).toBeNull();
    expect(outcome.evaluationOutcome.results[0]).toMatchObject({
      status: 'FAILED',
      submissionId: 'sub_1',
    });
    expect(applyEvaluatedResult).not.toHaveBeenCalled();
  });
});
