import type { DrawingOperation } from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FallbackDrawingJudgeProvider } from '../dist/modules/ai-judge/fallback.provider.js';
import {
  DEFAULT_GEMINI_MODEL,
  GeminiDrawingJudgeProvider,
} from '../dist/modules/ai-judge/gemini.provider.js';
import {
  EVALUATION_LEASE_BUFFER_MS,
  EVALUATION_LEASE_DURATION_MS,
} from '../dist/modules/ai-judge/judge.contract.js';
import {
  DEFAULT_NVIDIA_MODEL,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_RUBRIC_VERSION,
  NvidiaDrawingJudgeProvider,
} from '../dist/modules/ai-judge/nvidia.provider.js';
import { createConfiguredDrawingJudge } from '../dist/modules/ai-judge/provider.factory.js';
import { ProviderAvailabilityTracker } from '../dist/modules/ai-judge/providerAvailability.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';

const SAMPLE_STROKE: DrawingOperation = {
  type: 'stroke',
  sequence: 0,
  tool: 'brush',
  color: '#1D4ED8',
  size: 8,
  opacity: 100,
  points: [
    { x: 0.2, y: 0.2 },
    { x: 0.8, y: 0.2 },
    { x: 0.8, y: 0.8 },
    { x: 0.2, y: 0.8 },
    { x: 0.2, y: 0.2 },
  ],
};

async function seedArtifact(
  store: InMemorySubmissionArtifactStore,
  guestId = 'guest_1',
  roomId = 'room_1',
  roundId = 'round_1',
): Promise<string> {
  const { imagePath } = await store.saveCanonicalDrawing({
    roomId,
    matchId: 'match_1',
    roundId,
    guestId,
    operations: [SAMPLE_STROKE],
  });
  return imagePath;
}

function makeNvidiaOkResponse(scores = { r: 30, k: 22, rel: 12, c: 12 }) {
  const total = scores.r + scores.k + scores.rel + scores.c;
  return new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              recognizability: scores.r,
              keyVisualFeatures: scores.k,
              relevance: scores.rel,
              completeness: scores.c,
              totalScore: total,
              reasoning: 'Clear drawing.',
            }),
          },
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function makeGeminiOkResponse(
  scores = { r: 32, k: 24, rel: 13, c: 11 },
  overrideTotal?: number,
) {
  const total = overrideTotal ?? scores.r + scores.k + scores.rel + scores.c;
  return new Response(
    JSON.stringify({
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              {
                text: JSON.stringify({
                  recognizability: scores.r,
                  keyVisualFeatures: scores.k,
                  relevance: scores.rel,
                  completeness: scores.c,
                  totalScore: total,
                  reasoning: 'Recognizable sketch.',
                }),
              },
            ],
          },
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function buildFallbackSetup(fetchImpl: typeof fetch) {
  const store = new InMemorySubmissionArtifactStore();
  const primary = new NvidiaDrawingJudgeProvider({
    apiKey: 'nvapi-test-secret-key',
    artifactStore: store,
    fetchImpl,
  });
  const fallback = new GeminiDrawingJudgeProvider({
    apiKey: 'AIzaTestSecretKeyValue123456',
    artifactStore: store,
    fetchImpl,
  });
  const judge = new FallbackDrawingJudgeProvider({
    primary,
    fallback,
    primaryProviderName: 'nvidia',
    fallbackProviderName: 'gemini',
  });
  return { store, judge, primary, fallback };
}

describe('Phase 3 & 4 — Gemini Provider & NVIDIA -> Gemini Fallback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses NVIDIA when it succeeds and does not call Gemini', async () => {
    const mockFetch = vi.fn().mockResolvedValue(makeNvidiaOkResponse());
    const { store, judge } = buildFallbackSetup(
      mockFetch as unknown as typeof fetch,
    );
    const imagePath = await seedArtifact(store);

    const result = await judge.evaluateSubmission({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'square',
      difficulty: 'easy',
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      submission: {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        isBlank: false,
        imagePath,
      },
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(String(mockFetch.mock.calls[0]?.[0])).toContain(
      'integrate.api.nvidia.com',
    );
    expect(result.modelId).toBe(DEFAULT_NVIDIA_MODEL);
    expect(result.actualProvider).toBe('nvidia');
    expect(result.actualModelId).toBe(DEFAULT_NVIDIA_MODEL);
    expect(result.fallbackUsed).toBe(false);
    expect(result.primaryFailureCategory).toBeNull();
    expect(result.score.totalScore).toBe(76);
  });

  it('falls back to Gemini on NVIDIA 503 and preserves pinned modelId metadata', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('integrate.api.nvidia.com')) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'content safety screening is temporarily unavailable',
            },
          }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        );
      }
      return makeGeminiOkResponse({ r: 30, k: 25, rel: 12, c: 13 });
    });

    const { store, judge } = buildFallbackSetup(
      mockFetch as unknown as typeof fetch,
    );
    const imagePath = await seedArtifact(store);

    const result = await judge.evaluateSubmission({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'square',
      difficulty: 'easy',
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      submission: {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        isBlank: false,
        imagePath,
      },
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(String(mockFetch.mock.calls[1]?.[0])).toContain(
      `generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`,
    );
    expect(result.modelId).toBe(DEFAULT_NVIDIA_MODEL);
    expect(result.rubricVersion).toBe(DEFAULT_RUBRIC_VERSION);
    expect(result.actualProvider).toBe('gemini');
    expect(result.actualModelId).toBe(DEFAULT_GEMINI_MODEL);
    expect(result.fallbackUsed).toBe(true);
    expect(result.primaryFailureCategory).toBe('PROVIDER_UNAVAILABLE');
    expect(result.score.totalScore).toBe(80);
    expect(warnSpy).toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);
  });

  it('falls back to Gemini on NVIDIA timeout and 429 rate limits', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});

    for (const scenario of ['timeout', '429'] as const) {
      const mockFetch = vi.fn(async (url: string | URL | Request) => {
        if (String(url).includes('integrate.api.nvidia.com')) {
          if (scenario === 'timeout') {
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          return new Response('rate limit exceeded', { status: 429 });
        }
        return makeGeminiOkResponse({ r: 28, k: 20, rel: 12, c: 10 });
      });

      const { store, judge } = buildFallbackSetup(
        mockFetch as unknown as typeof fetch,
      );
      const imagePath = await seedArtifact(store);

      const result = await judge.evaluateSubmission({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'square',
        difficulty: 'easy',
        modelId: DEFAULT_NVIDIA_MODEL,
        rubricVersion: DEFAULT_RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath,
        },
      });

      expect(result.fallbackUsed).toBe(true);
      expect(result.actualProvider).toBe('gemini');
      expect(result.primaryFailureCategory).toBe(
        scenario === 'timeout' ? 'TIMEOUT' : 'RATE_LIMITED',
      );
      expect(result.score.totalScore).toBe(70);
    }
  });

  it('logs explicit warning on NVIDIA auth failure without leaking secrets and falls back', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('integrate.api.nvidia.com')) {
        return new Response('unauthorized nvapi-test-secret-key', {
          status: 401,
        });
      }
      return makeGeminiOkResponse();
    });

    const { store, judge } = buildFallbackSetup(
      mockFetch as unknown as typeof fetch,
    );
    const imagePath = await seedArtifact(store);

    const result = await judge.evaluateSubmission({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'square',
      difficulty: 'easy',
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      submission: {
        submissionId: 'sub_1',
        guestId: 'guest_1',
        isBlank: false,
        imagePath,
      },
    });

    expect(result.fallbackUsed).toBe(true);
    expect(result.primaryFailureCategory).toBe('AUTH_FAILURE');
    const logged = warnSpy.mock.calls.flat().join(' ');
    expect(logged).toContain('AUTH_FAILURE');
    expect(logged).not.toContain('nvapi-test-secret-key');
    expect(logged).not.toContain('AIzaTestSecretKeyValue123456');
  });

  it('fails safely with sanitized error when both providers return 503', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        return new Response('gemini down AIzaTestSecretKeyValue123456', {
          status: 503,
        });
      }
      return new Response('nvidia down nvapi-test-secret-key', { status: 503 });
    });

    const { store, judge } = buildFallbackSetup(
      mockFetch as unknown as typeof fetch,
    );
    const imagePath = await seedArtifact(store);

    await expect(
      judge.evaluateSubmission({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'square',
        difficulty: 'easy',
        modelId: DEFAULT_NVIDIA_MODEL,
        rubricVersion: DEFAULT_RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_1',
          guestId: 'guest_1',
          isBlank: false,
          imagePath,
        },
      }),
    ).rejects.toMatchObject({
      failureCategory: 'PROVIDER_UNAVAILABLE',
    });

    const logged = warnSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain('AIzaTestSecretKeyValue123456');
    expect(logged).not.toContain('nvapi-test-secret-key');
  });

  it('rejects malformed Gemini JSON, invalid schema, and mismatched totalScore', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const badResponses = [
      {
        label: 'invalid json',
        res: () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: { parts: [{ text: '{not-json' }] },
                },
              ],
            }),
            { status: 200 },
          ),
        expected: 'PARSE_FAILURE',
      },
      {
        label: 'out of range score',
        res: () => makeGeminiOkResponse({ r: 99, k: 20, rel: 10, c: 10 }, 139),
        expected: 'SCHEMA_VALIDATION_FAILURE',
      },
      {
        label: 'inconsistent totalScore',
        res: () => makeGeminiOkResponse({ r: 20, k: 20, rel: 10, c: 10 }, 99),
        expected: 'SCORE_VALIDATION_FAILURE',
      },
    ];

    for (const tc of badResponses) {
      const store = new InMemorySubmissionArtifactStore();
      const imagePath = await seedArtifact(store);
      const mockFetch = vi.fn().mockResolvedValue(tc.res());
      const gemini = new GeminiDrawingJudgeProvider({
        apiKey: 'AIzaTestSecretKeyValue123456',
        artifactStore: store,
        fetchImpl: mockFetch as unknown as typeof fetch,
      });

      await expect(
        gemini.evaluateSubmission({
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          targetWord: 'square',
          difficulty: 'easy',
          modelId: DEFAULT_GEMINI_MODEL,
          rubricVersion: DEFAULT_RUBRIC_VERSION,
          submission: {
            submissionId: 'sub_1',
            guestId: 'guest_1',
            isBlank: false,
            imagePath,
          },
        }),
      ).rejects.toMatchObject({
        failureCategory: tc.expected,
      });
    }
  });

  it('skips both providers for blank drawings and does not fall back on missing artifact', async () => {
    const mockFetch = vi.fn();
    const { store, judge } = buildFallbackSetup(
      mockFetch as unknown as typeof fetch,
    );

    const blankResult = await judge.evaluateSubmission({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'square',
      difficulty: 'easy',
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      submission: {
        submissionId: 'sub_blank',
        guestId: 'guest_1',
        isBlank: true,
        imagePath: null,
      },
    });
    expect(blankResult.score.totalScore).toBe(0);
    expect(mockFetch).not.toHaveBeenCalled();

    await expect(
      judge.evaluateSubmission({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'square',
        difficulty: 'easy',
        modelId: DEFAULT_NVIDIA_MODEL,
        rubricVersion: DEFAULT_RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_missing',
          guestId: 'guest_1',
          isBlank: false,
          imagePath: 'room_1/round_1/does_not_exist.json',
        },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(store).toBeDefined();
  });

  it('evaluates a full round consistently when one submission succeeds on NVIDIA and the other falls back to Gemini', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    let nvidiaCalls = 0;

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('integrate.api.nvidia.com')) {
        nvidiaCalls += 1;
        if (nvidiaCalls === 1) {
          return makeNvidiaOkResponse({ r: 30, k: 20, rel: 10, c: 10 });
        }
        return new Response('unavailable', { status: 503 });
      }
      return makeGeminiOkResponse({ r: 25, k: 20, rel: 10, c: 10 });
    });

    const { store, judge } = buildFallbackSetup(
      mockFetch as unknown as typeof fetch,
    );
    const p1Path = await seedArtifact(store, 'guest_1');
    const p2Path = await seedArtifact(store, 'guest_2');

    const roundResult = await judge.evaluateRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'square',
      difficulty: 'easy',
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
          isBlank: false,
          imagePath: p2Path,
        },
      ],
    });

    expect(roundResult.modelId).toBe(DEFAULT_NVIDIA_MODEL);
    expect(roundResult.rubricVersion).toBe(DEFAULT_RUBRIC_VERSION);
    expect(roundResult.scores).toHaveLength(2);
    expect(roundResult.scores[0]?.totalScore).toBe(70);
    expect(roundResult.scores[1]?.totalScore).toBe(65);
  });

  it('wires FallbackDrawingJudgeProvider in provider factory only when GEMINI_API_KEY is configured', () => {
    const store = new InMemorySubmissionArtifactStore();
    const withoutGemini = createConfiguredDrawingJudge(
      {
        AI_PROVIDER: 'nvidia',
        AI_MODEL: DEFAULT_NVIDIA_MODEL,
        NVIDIA_API_KEY: 'nvapi-test',
        NVIDIA_BASE_URL: undefined,
        GEMINI_API_KEY: undefined,
        GEMINI_MODEL: undefined,
      },
      { artifactStore: store },
    );
    expect(withoutGemini).toBeInstanceOf(NvidiaDrawingJudgeProvider);

    const withGemini = createConfiguredDrawingJudge(
      {
        AI_PROVIDER: 'nvidia',
        AI_MODEL: DEFAULT_NVIDIA_MODEL,
        NVIDIA_API_KEY: 'nvapi-test',
        NVIDIA_BASE_URL: undefined,
        GEMINI_API_KEY: 'AIzaTestKey',
        GEMINI_MODEL: 'gemini-3.5-flash-lite',
      },
      { artifactStore: store },
    );
    expect(withGemini).toBeInstanceOf(FallbackDrawingJudgeProvider);
    expect(withGemini?.modelId).toBe(DEFAULT_NVIDIA_MODEL);
  });

  it('keeps EVALUATION_LEASE_DURATION_MS safely above sequential dual-provider timeouts', () => {
    expect(EVALUATION_LEASE_DURATION_MS).toBeGreaterThanOrEqual(
      DEFAULT_REQUEST_TIMEOUT_MS * 2 + 20_000,
    );
    expect(EVALUATION_LEASE_DURATION_MS - DEFAULT_REQUEST_TIMEOUT_MS).toBe(
      EVALUATION_LEASE_BUFFER_MS,
    );
  });

  it('fails with TIMEOUT safely when both NVIDIA and Gemini time out sequentially', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockFetch = vi.fn(async () => {
      const abortErr = new Error('aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    });

    const { store, judge } = buildFallbackSetup(
      mockFetch as unknown as typeof fetch,
    );
    const imagePath = await seedArtifact(store);

    await expect(
      judge.evaluateSubmission({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        targetWord: 'square',
        difficulty: 'easy',
        modelId: DEFAULT_NVIDIA_MODEL,
        rubricVersion: DEFAULT_RUBRIC_VERSION,
        submission: {
          submissionId: 'sub_dual_timeout',
          guestId: 'guest_1',
          isBlank: false,
          imagePath,
        },
      }),
    ).rejects.toMatchObject({
      failureCategory: 'TIMEOUT',
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('distinguishes transient Gemini 429 / RESOURCE_EXHAUSTED from confirmed quota exhaustion', async () => {
    const cases = [
      {
        label: 'plain 429',
        body: 'Too many requests',
        expected: 'RATE_LIMITED',
      },
      {
        label: 'transient RESOURCE_EXHAUSTED per-minute',
        body: JSON.stringify({
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message:
              'Quota exceeded for quota metric GenerateRequests per minute.',
            details: [
              {
                violations: [
                  {
                    quotaId: 'GenerateRequestsPerMinutePerProjectPerModel',
                  },
                ],
              },
            ],
          },
        }),
        expected: 'RATE_LIMITED',
      },
      {
        label: 'confirmed daily quota exhaustion',
        body: JSON.stringify({
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: 'Quota exceeded for quota metric: requests per day.',
            details: [
              {
                violations: [
                  {
                    quotaId: 'GenerateRequestsPerDayPerProjectPerModel',
                  },
                ],
              },
            ],
          },
        }),
        expected: 'QUOTA_EXHAUSTED',
      },
      {
        label: 'confirmed billing exhaustion',
        body: JSON.stringify({
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: 'Billing account is disabled or insufficient quota.',
          },
        }),
        expected: 'QUOTA_EXHAUSTED',
      },
    ];

    for (const tc of cases) {
      const store = new InMemorySubmissionArtifactStore();
      const imagePath = await seedArtifact(store);
      const mockFetch = vi
        .fn()
        .mockResolvedValue(new Response(tc.body, { status: 429 }));
      const gemini = new GeminiDrawingJudgeProvider({
        apiKey: 'AIzaTestSecretKeyValue123456',
        artifactStore: store,
        fetchImpl: mockFetch as unknown as typeof fetch,
      });

      await expect(
        gemini.evaluateSubmission({
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          targetWord: 'square',
          difficulty: 'easy',
          modelId: DEFAULT_GEMINI_MODEL,
          rubricVersion: DEFAULT_RUBRIC_VERSION,
          submission: {
            submissionId: `sub_${tc.label}`,
            guestId: 'guest_1',
            isBlank: false,
            imagePath,
          },
        }),
        tc.label,
      ).rejects.toMatchObject({
        failureCategory: tc.expected,
      });
    }
  });

  it('skips NVIDIA during bounded AUTH_FAILURE cooldown even while Gemini succeeds, then retries after expiry', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});

    let currentMs = 1_700_000_000_000;
    let nvidiaShouldFailAuth = true;
    let nvidiaCalls = 0;
    let geminiCalls = 0;

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('integrate.api.nvidia.com')) {
        nvidiaCalls += 1;
        if (nvidiaShouldFailAuth) {
          return new Response('unauthorized', { status: 401 });
        }
        return makeNvidiaOkResponse({ r: 33, k: 22, rel: 12, c: 12 });
      }
      geminiCalls += 1;
      return makeGeminiOkResponse({ r: 28, k: 20, rel: 12, c: 10 });
    });

    const store = new InMemorySubmissionArtifactStore();
    const imagePath = await seedArtifact(store);
    const primaryAvailability = new ProviderAvailabilityTracker();
    const judge = new FallbackDrawingJudgeProvider({
      primary: new NvidiaDrawingJudgeProvider({
        apiKey: 'nvapi-test-secret-key',
        artifactStore: store,
        fetchImpl: mockFetch as unknown as typeof fetch,
      }),
      fallback: new GeminiDrawingJudgeProvider({
        apiKey: 'AIzaTestSecretKeyValue123456',
        artifactStore: store,
        fetchImpl: mockFetch as unknown as typeof fetch,
      }),
      primaryProviderName: 'nvidia',
      fallbackProviderName: 'gemini',
      primaryAvailability,
      now: () => new Date(currentMs),
    });

    const makeReq = (id: string) => ({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      targetWord: 'square',
      difficulty: 'easy' as const,
      modelId: DEFAULT_NVIDIA_MODEL,
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      submission: {
        submissionId: id,
        guestId: 'guest_1',
        isBlank: false,
        imagePath,
      },
    });

    // 1. First request hits NVIDIA (401), starts cooldown, falls back to Gemini.
    const r1 = await judge.evaluateSubmission(makeReq('sub_1'));
    expect(r1.fallbackUsed).toBe(true);
    expect(nvidiaCalls).toBe(1);
    expect(geminiCalls).toBe(1);
    expect(primaryAvailability.getStatus(new Date(currentMs)).available).toBe(
      false,
    );

    // 2. Second request 10s later skips NVIDIA completely and uses Gemini.
    currentMs += 10_000;
    const r2 = await judge.evaluateSubmission(makeReq('sub_2'));
    expect(r2.fallbackUsed).toBe(true);
    expect(r2.primaryFailureCategory).toBe('AUTH_FAILURE');
    expect(nvidiaCalls).toBe(1);
    expect(geminiCalls).toBe(2);
    expect(primaryAvailability.getStatus(new Date(currentMs)).available).toBe(
      false,
    );

    // 3. After 60s cooldown expires, NVIDIA is tried again and clears cooldown on success.
    currentMs += 60_000;
    nvidiaShouldFailAuth = false;
    const r3 = await judge.evaluateSubmission(makeReq('sub_3'));
    expect(r3.fallbackUsed).toBe(false);
    expect(r3.actualProvider).toBe('nvidia');
    expect(nvidiaCalls).toBe(2);
    expect(geminiCalls).toBe(2);
    expect(primaryAvailability.getStatus(new Date(currentMs)).available).toBe(
      true,
    );
  });
});
