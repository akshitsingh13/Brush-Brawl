import { describe, expect, it, vi } from 'vitest';
import {
  JudgeProviderError,
  type JudgeFailureCategory,
} from '../dist/modules/ai-judge/judge.schema.js';
import { NvidiaDrawingJudgeProvider } from '../dist/modules/ai-judge/nvidia.provider.js';
import type { MatchResultService } from '../dist/modules/match/matchResult.service.js';
import { evaluateRevealedRoundWithJudge } from '../dist/modules/match/matchReveal.service.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';

async function setupFixture() {
  const store = new InMemorySubmissionArtifactStore();
  const { imagePath } = await store.saveCanonicalDrawing({
    roomId: 'room_1',
    matchId: 'match_1',
    roundId: 'round_1',
    guestId: 'guest_1',
    operations: [
      {
        type: 'stroke',
        sequence: 0,
        tool: 'brush',
        color: '#242238',
        size: 8,
        opacity: 100,
        points: [
          { x: 0.2, y: 0.2 },
          { x: 0.7, y: 0.7 },
        ],
      },
    ],
  });

  const request = {
    roomId: 'room_1',
    matchId: 'match_1',
    roundId: 'round_1',
    targetWord: 'house',
    difficulty: 'medium' as const,
    submissions: [
      {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        isBlank: false,
        imagePath,
      },
      {
        submissionId: 'sub_2',
        guestId: 'guest_2',
        isBlank: true,
        imagePath: null,
      },
    ] as const,
  };

  return { store, imagePath, request };
}

async function expectJudgeFailureCategory(
  fetchImpl: typeof fetch,
  expectedCategory: JudgeFailureCategory,
  secret = 'nvapi-secret-do-not-expose',
): Promise<JudgeProviderError> {
  const { store, request } = await setupFixture();
  const provider = new NvidiaDrawingJudgeProvider({
    apiKey: secret,
    artifactStore: store,
    fetchImpl,
  });

  try {
    await provider.evaluateRound(request);
    expect.unreachable(`Expected failure category ${expectedCategory}`);
  } catch (error) {
    expect(error).toBeInstanceOf(JudgeProviderError);
    const judgeErr = error as JudgeProviderError;
    expect(judgeErr.failureCategory).toBe(expectedCategory);
    expect(judgeErr.message).not.toContain(secret);
    expect(judgeErr.message).not.toContain('Authorization');
    return judgeErr;
  }
}

describe('M5.5 Structured Response Validation & Failure Classification', () => {
  it('classifies HTTP error statuses, empty bodies, malformed HTTP JSON, network failures, and timeouts', async () => {
    await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('bad req', { status: 400 }),
      ) as unknown as typeof fetch,
      'INVALID_RESPONSE',
    );
    await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('unauthorized', { status: 401 }),
      ) as unknown as typeof fetch,
      'AUTH_FAILURE',
    );
    await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('forbidden', { status: 403 }),
      ) as unknown as typeof fetch,
      'AUTH_FAILURE',
    );
    await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('timeout', { status: 408 }),
      ) as unknown as typeof fetch,
      'TIMEOUT',
    );
    const rateErr = await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('rate limit', { status: 429 }),
      ) as unknown as typeof fetch,
      'RATE_LIMITED',
    );
    expect(rateErr.code).toBe('RATE_LIMITED');

    await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('server error', { status: 503 }),
      ) as unknown as typeof fetch,
      'PROVIDER_UNAVAILABLE',
    );
    await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('teapot', { status: 418 }),
      ) as unknown as typeof fetch,
      'PROVIDER_UNAVAILABLE',
    );
    await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('   ', { status: 200 }),
      ) as unknown as typeof fetch,
      'PARSE_FAILURE',
    );
    await expectJudgeFailureCategory(
      vi.fn(
        async () => new Response('<html>not-json</html>', { status: 200 }),
      ) as unknown as typeof fetch,
      'PARSE_FAILURE',
    );
    await expectJudgeFailureCategory(
      vi.fn(async () => {
        throw new Error('ECONNRESET nvapi-secret-do-not-expose');
      }) as unknown as typeof fetch,
      'NETWORK_FAILURE',
    );
  });

  it('classifies malformed provider structures, refusals, truncated output, and reasoning-only responses', async () => {
    const cases: Array<{ body: unknown; category: JudgeFailureCategory }> = [
      { body: ['not-an-object'], category: 'INVALID_RESPONSE' },
      { body: {}, category: 'INVALID_RESPONSE' },
      { body: { choices: [] }, category: 'INVALID_RESPONSE' },
      { body: { choices: [{}] }, category: 'INVALID_RESPONSE' },
      {
        body: { choices: [{ message: { content: null } }] },
        category: 'INVALID_RESPONSE',
      },
      {
        body: { choices: [{ message: { content: 123 } }] },
        category: 'INVALID_RESPONSE',
      },
      {
        body: { choices: [{ message: { content: '   ' } }] },
        category: 'INVALID_RESPONSE',
      },
      {
        body: {
          choices: [
            {
              finish_reason: 'stop',
              message: { refusal: 'Cannot evaluate', content: null },
            },
          ],
        },
        category: 'PROVIDER_REFUSAL',
      },
      {
        body: {
          choices: [
            {
              finish_reason: 'content_filter',
              message: { content: '' },
            },
          ],
        },
        category: 'PROVIDER_REFUSAL',
      },
      {
        body: {
          choices: [
            {
              finish_reason: 'length',
              message: { content: '{"recognizability": 30' },
            },
          ],
        },
        category: 'INCOMPLETE_RESPONSE',
      },
      {
        body: {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: { content: '{}' },
            },
          ],
        },
        category: 'INCOMPLETE_RESPONSE',
      },
      {
        body: {
          choices: [
            {
              finish_reason: 'stop',
              message: {
                reasoning_content: 'Thought process only...',
                content: '',
              },
            },
          ],
        },
        category: 'INCOMPLETE_RESPONSE',
      },
    ];

    for (const c of cases) {
      await expectJudgeFailureCategory(
        vi.fn(
          async () => new Response(JSON.stringify(c.body), { status: 200 }),
        ) as unknown as typeof fetch,
        c.category,
      );
    }
  });

  it('rejects markdown-fenced JSON, extra fields, missing/typed/out-of-range/null scores, inconsistent totals, and invalid reasoning', async () => {
    const validObj = {
      recognizability: 30,
      keyVisualFeatures: 20,
      relevance: 12,
      completeness: 10,
      totalScore: 72,
      reasoning: 'Clear house.',
    };

    const contentCases: Array<{
      content: string;
      category: JudgeFailureCategory;
    }> = [
      { content: 'not-json', category: 'PARSE_FAILURE' },
      {
        content: '```json\n' + JSON.stringify(validObj) + '\n```',
        category: 'PARSE_FAILURE',
      },
      { content: JSON.stringify([validObj]), category: 'INVALID_RESPONSE' },
      {
        content: JSON.stringify({ ...validObj, extraField: 'unexpected' }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({
          recognizability: 30,
          keyVisualFeatures: 20,
          relevance: 12,
          completeness: 10,
          totalScore: 72,
        }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({ ...validObj, recognizability: '30' }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({ ...validObj, recognizability: 30.5 }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({ ...validObj, relevance: -1 }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({ ...validObj, recognizability: 41 }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({ ...validObj, completeness: null }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({ ...validObj, reasoning: '   ' }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({ ...validObj, reasoning: 42 }),
        category: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        content: JSON.stringify({ ...validObj, totalScore: 90 }),
        category: 'SCORE_VALIDATION_FAILURE',
      },
    ];

    for (const c of contentCases) {
      await expectJudgeFailureCategory(
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                choices: [
                  { finish_reason: 'stop', message: { content: c.content } },
                ],
              }),
              { status: 200 },
            ),
        ) as unknown as typeof fetch,
        c.category,
      );
    }
  });

  it('prevents invalid provider results from reaching MatchResultService and preserves blank-drawing zero scores', async () => {
    const { store, imagePath } = await setupFixture();
    const failingProvider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-test-key',
      artifactStore: store,
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      recognizability: 30,
                      keyVisualFeatures: 20,
                      relevance: 10,
                      completeness: 10,
                      totalScore: 100, // inconsistent
                      reasoning: 'Bad sum.',
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          ),
      ) as unknown as typeof fetch,
    });

    const applyEvaluatedResult = vi.fn(async () => null);
    await expect(
      evaluateRevealedRoundWithJudge(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          roundNumber: 1,
          isSuddenDeath: false,
          targetWord: 'house',
          difficulty: 'medium',
          revealedAt: new Date('2026-12-17T00:00:00.000Z'),
          submissions: [
            {
              submissionId: 'sub_1',
              guestId: 'guest_1',
              isBlank: false,
              imagePath,
              submittedAt: new Date('2026-12-17T00:00:00.000Z'),
            },
            {
              submissionId: 'sub_2',
              guestId: 'guest_2',
              isBlank: true,
              imagePath: null,
              submittedAt: new Date('2026-12-17T00:00:00.000Z'),
            },
          ],
          artifactStore: store,
        },
        {
          drawingJudge: failingProvider,
          matchResultService: {
            applyEvaluatedResult,
          } as unknown as MatchResultService,
        },
      ),
    ).rejects.toThrow(/inconsistent totalScore/i);
    expect(applyEvaluatedResult).not.toHaveBeenCalled();

    // Blank-only round makes 0 API calls
    const mockFetch = vi.fn();
    const blankProvider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-test-key',
      artifactStore: store,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const blankRes = await blankProvider.evaluateRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'house',
      difficulty: 'medium',
      submissions: [
        {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: true,
          imagePath: null,
        },
        {
          submissionId: 'sub_2',
          guestId: 'guest_2',
          isBlank: true,
          imagePath: null,
        },
      ],
    });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(blankRes.scores.map((s) => s.totalScore)).toEqual([0, 0]);
  });
});
