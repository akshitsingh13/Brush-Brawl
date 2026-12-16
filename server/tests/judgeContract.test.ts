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

  it('injects an abstract DrawingJudge test double and forwards its result to MatchResultService.applyEvaluatedResult', async () => {
    const handoff = makeHandoffContext();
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

    const evaluateRound = vi.fn(async () => expectedResult);
    const judge: DrawingJudge = {
      evaluateSubmission: vi.fn(),
      evaluateRound,
    };
    const applyEvaluatedResult = vi.fn(async () => null);
    const mockResultService = {
      applyEvaluatedResult,
    } as unknown as MatchResultService;

    await evaluateRevealedRoundWithJudge(handoff, {
      drawingJudge: judge,
      matchResultService: mockResultService,
    });

    expect(evaluateRound).toHaveBeenCalledTimes(1);
    expect(evaluateRound).toHaveBeenCalledWith(
      toJudgeEvaluationRequest(handoff),
    );
    expect(applyEvaluatedResult).toHaveBeenCalledTimes(1);
    expect(applyEvaluatedResult).toHaveBeenCalledWith(expectedResult, {});
  });

  it('propagates judge failures without fabricating scores or calling applyEvaluatedResult', async () => {
    const judge: DrawingJudge = {
      evaluateSubmission: vi.fn(),
      evaluateRound: vi.fn(async () => {
        throw new Error('Judge unavailable');
      }),
    };
    const applyEvaluatedResult = vi.fn(async () => null);
    const mockResultService = {
      applyEvaluatedResult,
    } as unknown as MatchResultService;

    await expect(
      evaluateRevealedRoundWithJudge(makeHandoffContext(), {
        drawingJudge: judge,
        matchResultService: mockResultService,
      }),
    ).rejects.toThrow('Judge unavailable');

    expect(applyEvaluatedResult).not.toHaveBeenCalled();
  });
});
