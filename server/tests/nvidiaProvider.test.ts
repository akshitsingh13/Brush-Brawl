import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseEnv } from '../dist/config/env.js';
import {
  DEFAULT_NVIDIA_BASE_URL,
  DEFAULT_NVIDIA_MODEL,
  DEFAULT_RUBRIC_VERSION,
  NvidiaDrawingJudgeProvider,
} from '../dist/modules/ai-judge/nvidia.provider.js';
import { createConfiguredDrawingJudge } from '../dist/modules/ai-judge/provider.factory.js';
import type { MatchResultService } from '../dist/modules/match/matchResult.service.js';
import { evaluateRevealedRoundWithJudge } from '../dist/modules/match/matchReveal.service.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';

function makeRequest(p1Path: string, p2Blank = true) {
  return {
    roomId: 'room_1',
    matchId: 'match_1',
    roundId: 'round_1',
    targetWord: 'house',
    difficulty: 'easy' as const,
    submissions: [
      {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        isBlank: false,
        imagePath: p1Path,
      },
      {
        submissionId: 'sub_2',
        guestId: 'guest_2',
        isBlank: p2Blank,
        imagePath: null,
      },
    ] as const,
  };
}

async function seedArtifact(store: InMemorySubmissionArtifactStore) {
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
        size: 10,
        opacity: 100,
        points: [
          { x: 0.2, y: 0.3 },
          { x: 0.6, y: 0.3 },
        ],
      },
    ],
  });
  return imagePath;
}

describe('M5.3B Stage B & C — NvidiaDrawingJudgeProvider & Provider Selection', () => {
  it('sends the verified OpenAI-compatible payload, skips blank drawings, and validates the response', async () => {
    const store = new InMemorySubmissionArtifactStore();
    const p1Path = await seedArtifact(store);
    const capturedCalls: Array<{ url: string; init: RequestInit }> = [];

    const mockFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      capturedCalls.push({ url: String(url), init: init ?? {} });
      return new Response(
        JSON.stringify({
          model: `private/${DEFAULT_NVIDIA_MODEL}`,
          choices: [
            {
              message: {
                content: JSON.stringify({
                  recognizability: 35,
                  keyVisualFeatures: 25,
                  relevance: 14,
                  completeness: 12,
                  totalScore: 86,
                  reasoning: 'Clear house outline with roof and door.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const provider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-test-secret-do-not-leak',
      artifactStore: store,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const result = await provider.evaluateRound(makeRequest(p1Path, true));

    // Blank submission skipped without calling NVIDIA
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(capturedCalls[0]!.url).toBe(
      `${DEFAULT_NVIDIA_BASE_URL}/chat/completions`,
    );

    const headers = capturedCalls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer nvapi-test-secret-do-not-leak');

    const sentBody = JSON.parse(String(capturedCalls[0]!.init.body)) as {
      model: string;
      temperature: number;
      top_p: number;
      max_tokens: number;
      chat_template_kwargs: { enable_thinking: boolean };
      response_format: {
        type: string;
        json_schema: { strict: boolean; name: string };
      };
      messages: Array<{
        role: string;
        content: unknown;
      }>;
    };

    expect(sentBody.model).toBe(DEFAULT_NVIDIA_MODEL);
    expect(sentBody.temperature).toBe(0.6);
    expect(sentBody.top_p).toBe(0.95);
    expect(sentBody.max_tokens).toBe(512);
    expect(sentBody.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(sentBody.response_format.type).toBe('json_schema');
    expect(sentBody.response_format.json_schema.strict).toBe(true);

    const userContent = sentBody.messages[1]!.content as Array<{
      type: string;
      text?: string;
      image_url?: { url: string };
    }>;
    expect(userContent[0]!.text).toContain('Authoritative Target Word: house');
    expect(userContent[0]!.text).toContain('Authoritative Difficulty: easy');
    expect(
      userContent[1]!.image_url?.url.startsWith('data:image/png;base64,'),
    ).toBe(true);

    expect(result).toEqual({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: 'v1',
      scores: [
        {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          totalScore: 86,
          breakdown: {
            recognizabilityScore: 35,
            keyFeaturesScore: 25,
            relevanceScore: 14,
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
    });
  });

  it('rejects invalid JSON, missing choices/content, out-of-range scores, and inconsistent totals', async () => {
    const store = new InMemorySubmissionArtifactStore();
    const p1Path = await seedArtifact(store);

    const badPayloads: Array<unknown> = [
      'not-json',
      JSON.stringify({ choices: [] }),
      JSON.stringify({ choices: [{ message: {} }] }),
      JSON.stringify({ choices: [{ message: { content: 'not-json' } }] }),
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                recognizability: 45, // exceeds max 40 — must not be clamped
                keyVisualFeatures: 20,
                relevance: 10,
                completeness: 10,
                totalScore: 85,
                reasoning: 'Out of range.',
              }),
            },
          },
        ],
      }),
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                recognizability: 30,
                keyVisualFeatures: 20,
                relevance: 10,
                completeness: 10,
                totalScore: 99, // inconsistent with 70
                reasoning: 'Inconsistent total.',
              }),
            },
          },
        ],
      }),
    ];

    for (const body of badPayloads) {
      const provider = new NvidiaDrawingJudgeProvider({
        apiKey: 'nvapi-test-key',
        artifactStore: store,
        fetchImpl: vi.fn(
          async () =>
            new Response(
              typeof body === 'string' ? body : JSON.stringify(body),
              { status: 200 },
            ),
        ) as unknown as typeof fetch,
      });

      await expect(
        provider.evaluateRound(makeRequest(p1Path)),
      ).rejects.toThrow();
    }
  });

  it('maps 401/403, 429, 5xx, network errors, and timeouts to sanitized errors without leaking the API key', async () => {
    const store = new InMemorySubmissionArtifactStore();
    const p1Path = await seedArtifact(store);
    const secret = 'nvapi-super-secret-token-xyz';

    for (const status of [401, 403, 429, 400, 502]) {
      const provider = new NvidiaDrawingJudgeProvider({
        apiKey: secret,
        artifactStore: store,
        fetchImpl: vi.fn(
          async () =>
            new Response(`upstream error referencing ${secret}`, { status }),
        ) as unknown as typeof fetch,
      });

      try {
        await provider.evaluateRound(makeRequest(p1Path));
        expect.unreachable(`Expected status ${status} to reject`);
      } catch (error) {
        const msg = (error as Error).message;
        expect(msg).not.toContain(secret);
      }
    }

    // Network failure
    const netProvider = new NvidiaDrawingJudgeProvider({
      apiKey: secret,
      artifactStore: store,
      fetchImpl: vi.fn(async () => {
        throw new Error(`ECONNREFUSED with ${secret}`);
      }) as unknown as typeof fetch,
    });
    await expect(
      netProvider.evaluateRound(makeRequest(p1Path)),
    ).rejects.toThrow(/unable to reach/i);

    // Timeout (AbortError)
    const timeoutProvider = new NvidiaDrawingJudgeProvider({
      apiKey: secret,
      artifactStore: store,
      timeoutMs: 5,
      fetchImpl: vi.fn((_url: string | URL, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }) as unknown as typeof fetch,
    });
    await expect(
      timeoutProvider.evaluateRound(makeRequest(p1Path)),
    ).rejects.toThrow(/timed out/i);
  });

  it('validates AI_PROVIDER, selects NvidiaDrawingJudgeProvider, rejects missing keys/unsupported providers, and skips NVIDIA keys when disabled', () => {
    const nvidiaEnv = parseEnv({
      AI_PROVIDER: 'nvidia',
      AI_MODEL: DEFAULT_NVIDIA_MODEL,
      NVIDIA_API_KEY: 'nvapi-valid-test-key',
      NVIDIA_BASE_URL: DEFAULT_NVIDIA_BASE_URL,
    });
    const judge = createConfiguredDrawingJudge(nvidiaEnv);
    expect(judge).toBeInstanceOf(NvidiaDrawingJudgeProvider);

    expect(() =>
      parseEnv({
        AI_PROVIDER: 'nvidia',
      }),
    ).toThrow(/NVIDIA_API_KEY/);

    expect(() =>
      parseEnv({
        AI_PROVIDER: 'unsupported-provider',
      }),
    ).toThrow(/AI_PROVIDER/);

    const disabledEnv = parseEnv({
      AI_PROVIDER: 'disabled',
    });
    expect(createConfiguredDrawingJudge(disabledEnv)).toBeUndefined();

    const omittedEnv = parseEnv({});
    expect(createConfiguredDrawingJudge(omittedEnv)).toBeUndefined();
  });

  it('wires createConfiguredDrawingJudge through server.ts composition root without NVIDIA imports in match services', async () => {
    const serverSource = readFileSync(
      join(process.cwd(), 'server/src/server.ts'),
      'utf8',
    );
    expect(serverSource).toContain('createConfiguredDrawingJudge');
    expect(serverSource).toContain('drawingJudge,');
    expect(serverSource).not.toContain('nvidia.provider');

    const store = new InMemorySubmissionArtifactStore();
    const p1Path = await seedArtifact(store);
    const mockFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            model: DEFAULT_NVIDIA_MODEL,
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    recognizability: 30,
                    keyVisualFeatures: 22,
                    relevance: 12,
                    completeness: 11,
                    totalScore: 75,
                    reasoning: 'Recognizable house drawing.',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    const env = parseEnv({
      AI_PROVIDER: 'nvidia',
      AI_MODEL: DEFAULT_NVIDIA_MODEL,
      NVIDIA_API_KEY: 'nvapi-composition-root-test',
    });
    const drawingJudge = createConfiguredDrawingJudge(env, {
      artifactStore: store,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(drawingJudge).toBeDefined();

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
          submissions: [
            {
              id: 'sub_1',
              roundId: 'round_1',
              guestId: 'guest_1',
              evaluation: evaluations.get('sub_1') ?? null,
            },
            {
              id: 'sub_2',
              roundId: 'round_1',
              guestId: 'guest_2',
              evaluation: evaluations.get('sub_2') ?? null,
            },
          ],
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

    const applyEvaluatedResult = vi.fn(async () => null);
    await evaluateRevealedRoundWithJudge(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        isSuddenDeath: false,
        targetWord: 'house',
        difficulty: 'easy',
        revealedAt: new Date('2026-12-17T00:00:00.000Z'),
        submissions: [
          {
            submissionId: 'sub_1',
            guestId: 'guest_1',
            isBlank: false,
            imagePath: p1Path,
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
        prisma: mockPrisma as never,
        drawingJudge: drawingJudge!,
        matchResultService: {
          applyEvaluatedResult,
        } as unknown as MatchResultService,
      },
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(applyEvaluatedResult).toHaveBeenCalledTimes(1);
    expect(applyEvaluatedResult.mock.calls[0]?.[0]).toMatchObject({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      modelId: DEFAULT_NVIDIA_MODEL,
      scores: [
        { submissionId: 'sub_1', guestId: 'guest_1', totalScore: 75 },
        { submissionId: 'sub_2', guestId: 'guest_2', totalScore: 0 },
      ],
    });
  });

  it('M5.6C.1 evaluates a single non-blank submission via evaluateSubmission() and skips NVIDIA for blank submissions', async () => {
    const store = new InMemorySubmissionArtifactStore();
    const p1Path = await seedArtifact(store);
    const mockFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            model: DEFAULT_NVIDIA_MODEL,
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    recognizability: 35,
                    keyVisualFeatures: 24,
                    relevance: 14,
                    completeness: 12,
                    totalScore: 85,
                    reasoning: 'Clear house silhouette.',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    const provider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-single-sub-test',
      artifactStore: store,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const nonBlankResult = await provider.evaluateSubmission({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'house',
      difficulty: 'medium',
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      submission: {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        isBlank: false,
        imagePath: p1Path,
      },
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(nonBlankResult).toEqual({
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      score: {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        totalScore: 85,
        breakdown: {
          recognizabilityScore: 35,
          keyFeaturesScore: 24,
          relevanceScore: 14,
          completenessScore: 12,
        },
      },
    });

    const blankResult = await provider.evaluateSubmission({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'house',
      difficulty: 'medium',
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      submission: {
        submissionId: 'sub_2',
        guestId: 'guest_2',
        isBlank: true,
        imagePath: null,
      },
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(blankResult).toEqual({
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      score: {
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
    });
  });

  it('M5.6C.1 rejects modelId or rubricVersion mismatches without calling NVIDIA', async () => {
    const store = new InMemorySubmissionArtifactStore();
    const p1Path = await seedArtifact(store);
    const mockFetch = vi.fn();

    const provider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-mismatch-test',
      artifactStore: store,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    await expect(
      provider.evaluateSubmission({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'house',
        difficulty: 'medium',
        modelId: 'different/model-id',
        rubricVersion: DEFAULT_RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: p1Path,
        },
      }),
    ).rejects.toThrow(/does not match requested modelId/i);

    await expect(
      provider.evaluateSubmission({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'house',
        difficulty: 'medium',
        modelId: DEFAULT_NVIDIA_MODEL,
        rubricVersion: 'v999',
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: p1Path,
        },
      }),
    ).rejects.toThrow(/does not match requested rubricVersion/i);

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('logs sanitized structured details for HTTP 503 responses without exposing credentials', async () => {
    const store = new InMemorySubmissionArtifactStore();
    const p1Path = await seedArtifact(store);
    const apiKey = 'nvapi-super-secret-503-test-key';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const verboseBody = JSON.stringify({
      error: `Service overloaded for key ${apiKey} Authorization Bearer eyJhbGciOiJIUzI1NiJ9.secret`,
      detail: 'x'.repeat(500),
    });

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(verboseBody, {
        status: 503,
        headers: {
          'content-type': 'application/json',
          'retry-after': '12',
        },
      }),
    );

    const provider = new NvidiaDrawingJudgeProvider({
      apiKey,
      artifactStore: store,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    await expect(
      provider.evaluateSubmission({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'house',
        difficulty: 'medium',
        modelId: DEFAULT_NVIDIA_MODEL,
        rubricVersion: DEFAULT_RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: p1Path,
        },
      }),
    ).rejects.toMatchObject({
      failureCategory: 'PROVIDER_UNAVAILABLE',
      retryAfterMs: 12_000,
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [prefix, payloadJson] = warnSpy.mock.calls[0] ?? [];
    expect(prefix).toBe('[nvidia-judge] provider error response');
    const payload = JSON.parse(String(payloadJson)) as {
      status: number;
      modelId: string;
      retryAfterMs: number | null;
      bodySnippet: string;
    };
    expect(payload.status).toBe(503);
    expect(payload.modelId).toBe(DEFAULT_NVIDIA_MODEL);
    expect(payload.retryAfterMs).toBe(12_000);
    expect(payload.bodySnippet).not.toContain(apiKey);
    expect(payload.bodySnippet).not.toContain('eyJhbGciOiJIUzI1NiJ9.secret');
    expect(payload.bodySnippet).toContain('[REDACTED]');
    expect(payload.bodySnippet.length).toBeLessThanOrEqual(301);

    warnSpy.mockRestore();
  });
});
