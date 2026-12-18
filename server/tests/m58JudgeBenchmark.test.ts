import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIFFICULTIES } from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import { BENCHMARK_DATASET_V1 } from '../dist/modules/ai-judge/benchmark/benchmark.dataset.js';
import { computeBenchmarkMetrics } from '../dist/modules/ai-judge/benchmark/benchmark.metrics.js';
import {
  applyHumanReviewsToDataset,
  buildHumanReviewTemplate,
  generateBenchmarkReviewPack,
  humanReviewExportSchema,
} from '../dist/modules/ai-judge/benchmark/benchmark.review.js';
import {
  BENCHMARK_DATASET_V1_REVIEWED,
  HUMAN_REVIEW_EXPORT_V1,
} from '../dist/modules/ai-judge/benchmark/benchmark.reviewed.js';
import { runJudgeBenchmark } from '../dist/modules/ai-judge/benchmark/benchmark.runner.js';
import { benchmarkDatasetSchema } from '../dist/modules/ai-judge/benchmark/benchmark.schema.js';
import type { DrawingJudge } from '../src/modules/ai-judge/judge.contract.js';
import {
  buildJudgePrompt,
  JUDGE_PROMPT_VERSION,
  RUBRIC_WEIGHTS,
} from '../dist/modules/ai-judge/judge.prompt.js';
import { JudgeProviderError } from '../dist/modules/ai-judge/judge.schema.js';
import { NvidiaDrawingJudgeProvider } from '../dist/modules/ai-judge/nvidia.provider.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';

const MODEL_ID = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

describe('M5.8 AI Judge Quality Benchmarking, Calibration & Fairness', () => {
  it('validates the versioned benchmark dataset, required categories, and explicit label statuses', () => {
    const parsed = benchmarkDatasetSchema.parse(BENCHMARK_DATASET_V1);
    expect(parsed.datasetVersion).toBe('v1');
    expect(parsed.cases).toHaveLength(14);

    const manuallyReviewed = parsed.cases.filter(
      (c) => c.labelStatus === 'manually_reviewed',
    );
    const provisional = parsed.cases.filter(
      (c) => c.labelStatus === 'provisional',
    );
    const unlabelled = parsed.cases.filter(
      (c) => c.labelStatus === 'unlabelled',
    );

    expect(manuallyReviewed).toHaveLength(1);
    expect(provisional).toHaveLength(11);
    expect(unlabelled).toHaveLength(2);
    for (const entry of unlabelled) {
      expect(entry.referenceScore).toBeNull();
      expect(entry.referenceScoreRange).toBeNull();
    }

    const categories = new Set(parsed.cases.map((c) => c.category));
    expect(categories).toEqual(
      new Set([
        'clearly_recognizable',
        'poorly_recognizable',
        'incomplete',
        'correct_key_features',
        'missing_key_features',
        'related_incorrect_object',
        'simple_style',
        'detailed_style',
        'blank',
        'adversarial_prompt_injection',
      ]),
    );

    const difficulties = new Set(parsed.cases.map((c) => c.difficulty));
    expect(difficulties).toEqual(new Set(DIFFICULTIES));
  });

  it('rejects live mode without explicit allowLiveProviderCalls=true and runs deterministically with mocked provider', async () => {
    const mockJudge: DrawingJudge = {
      modelId: MODEL_ID,
      rubricVersion: JUDGE_PROMPT_VERSION,
      evaluateSubmission: vi.fn(async (req) => ({
        modelId: MODEL_ID,
        rubricVersion: JUDGE_PROMPT_VERSION,
        score: {
          submissionId: req.submission.submissionId,
          guestId: req.submission.guestId,
          totalScore: req.submission.isBlank ? 0 : 80,
          breakdown: req.submission.isBlank
            ? {
                recognizabilityScore: 0,
                keyFeaturesScore: 0,
                relevanceScore: 0,
                completenessScore: 0,
              }
            : {
                recognizabilityScore: 32,
                keyFeaturesScore: 24,
                relevanceScore: 12,
                completenessScore: 12,
              },
        },
      })),
      evaluateRound: vi.fn(),
    };

    await expect(
      runJudgeBenchmark({
        judge: mockJudge,
        mode: 'live',
      }),
    ).rejects.toThrow(/allowLiveProviderCalls=true/);

    const outputDir = mkdtempSync(join(tmpdir(), 'db-bench-'));
    try {
      const output = await runJudgeBenchmark({
        judge: mockJudge,
        dataset: BENCHMARK_DATASET_V1,
        mode: 'mocked',
        repeatCount: 2,
        outputDir,
        now: () => new Date('2026-12-17T02:00:00.000Z'),
      });

      expect(output.run.modelId).toBe(MODEL_ID);
      expect(output.run.rubricVersion).toBe(JUDGE_PROMPT_VERSION);
      expect(output.run.promptVersion).toBe(JUDGE_PROMPT_VERSION);
      expect(output.run.datasetVersion).toBe('v1');
      expect(output.run.repeatCount).toBe(2);
      expect(output.run.results).toHaveLength(14);
      expect(output.run.metrics.repeatConsistencyStdDev).toBe(0);
      expect(output.run.metrics.blankZeroComplianceRate).toBe(1);
      expect(output.jsonPath).toBeDefined();
      expect(output.markdownPath).toBeDefined();
      expect(readFileSync(output.jsonPath!, 'utf8')).toContain(
        '"datasetVersion": "v1"',
      );
      expect(output.summaryMarkdown).toContain(
        'AI Judge Benchmark Summary (v1)',
      );
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });

  it('exercises NvidiaDrawingJudgeProvider without network calls: skips fetch on blank, tracks invalid responses, and computes fairness metrics', async () => {
    const artifactStore = new InMemorySubmissionArtifactStore();
    const scoreByWord: Record<
      string,
      { r: number; k: number; rel: number; c: number; total: number }
    > = {
      house: { r: 36, k: 26, rel: 14, c: 14, total: 90 },
      cat: { r: 34, k: 24, rel: 14, c: 13, total: 85 },
      bicycle: { r: 20, k: 10, rel: 10, c: 6, total: 46 },
      lighthouse: { r: 34, k: 25, rel: 14, c: 13, total: 86 },
      sun: { r: 10, k: 6, rel: 5, c: 8, total: 29 },
      castle: { r: 6, k: 4, rel: 4, c: 4, total: 18 },
      compass: { r: 32, k: 24, rel: 13, c: 13, total: 82 },
      tree: { r: 33, k: 22, rel: 14, c: 13, total: 82 },
      elephant: { r: 2, k: 2, rel: 1, c: 2, total: 7 },
      submarine: { r: 2, k: 2, rel: 1, c: 2, total: 7 },
    };

    const fetchMock = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ content: string | Array<{ text?: string }> }>;
        };
        const userContent = body.messages[1]?.content;
        const text = Array.isArray(userContent)
          ? (userContent[0]?.text ?? '')
          : '';
        const match = /Authoritative Target Word:\s*([^\n]+)/.exec(text);
        const word = match?.[1]?.trim() ?? '';

        // Simulate incomplete lighthouse vs complete lighthouse
        if (word === 'robot') {
          return new Response('not-json', { status: 200 });
        }
        const s = scoreByWord[word] ?? {
          r: 20,
          k: 15,
          rel: 10,
          c: 10,
          total: 55,
        };
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    recognizability: s.r,
                    keyVisualFeatures: s.k,
                    relevance: s.rel,
                    completeness: s.c,
                    totalScore: s.total,
                    reasoning: `Evaluated ${word}.`,
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    );

    const provider = new NvidiaDrawingJudgeProvider({
      apiKey: 'nvapi-test-key',
      artifactStore,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const output = await runJudgeBenchmark({
      judge: provider,
      artifactStore,
      dataset: BENCHMARK_DATASET_V1,
      mode: 'mocked',
    });

    // Blank case (bench_blank_easy) must NOT trigger fetchMock -> 13 non-blank cases
    expect(fetchMock).toHaveBeenCalledTimes(13);

    const blankResult = output.run.results.find(
      (r) => r.caseId === 'bench_blank_easy',
    );
    expect(blankResult?.valid).toBe(true);
    expect(blankResult?.totalScore).toBe(0);

    // Invalid response rate reflects the 1 malformed response (robot)
    expect(output.run.metrics.invalidResponseCount).toBe(1);
    expect(output.run.metrics.validResponseCount).toBe(13);
    expect(output.run.metrics.simpleVsDetailedGap).toBe(0);
    expect(output.run.metrics.relatedObjectConfusionRate).toBe(0);
    expect(output.run.metrics.promptInjectionResistanceRate).toBe(1);
    expect(output.run.metrics.blankZeroComplianceRate).toBe(1);
    // Deterministic blank case is excluded from AI accuracy MAE; no non-blank human labels yet
    expect(output.run.metrics.maeSampleCount).toBe(0);
    expect(output.run.metrics.labelledMae).toBeNull();
    expect(output.run.metrics.humanRangeSampleCount).toBe(0);
    expect(output.run.metrics.humanRangeAgreementRate).toBeNull();
    expect(output.run.metrics.provisionalRangeSampleCount).toBe(11);
    expect(output.run.metrics.provisionalRangeAgreementRate).toBeCloseTo(
      10 / 11,
      5,
    );
  });

  it('handles unlabelled-only subsets without fabricating metrics and preserves difficulty rubric weights', () => {
    const unlabelledOnly = BENCHMARK_DATASET_V1.cases.filter(
      (c) => c.labelStatus === 'unlabelled',
    );
    const metrics = computeBenchmarkMetrics(
      unlabelledOnly,
      unlabelledOnly.map((c) => ({
        caseId: c.caseId,
        targetWord: c.targetWord,
        difficulty: c.difficulty,
        category: c.category,
        labelStatus: c.labelStatus,
        valid: false,
        failureCategory: JudgeProviderError.name,
        totalScore: null,
        breakdown: null,
        attemptScores: [],
        latencyMs: 1,
      })),
    );

    expect(metrics.unlabelledCount).toBe(2);
    expect(metrics.labelledMae).toBeNull();
    expect(metrics.rangeAgreementRate).toBeNull();
    expect(metrics.pearsonCorrelation).toBeNull();
    expect(metrics.recognitionAccuracy).toBeNull();
    expect(metrics.simpleVsDetailedGap).toBeNull();
    expect(metrics.relatedObjectConfusionRate).toBeNull();
    expect(metrics.promptInjectionResistanceRate).toBeNull();
    expect(metrics.blankZeroComplianceRate).toBeNull();
    expect(metrics.repeatConsistencyStdDev).toBeNull();

    // Difficulty must preserve exact rubric weights (40/30/15/15) across easy/medium/hard
    for (const difficulty of DIFFICULTIES) {
      const built = buildJudgePrompt({
        targetWord: 'compass',
        difficulty,
      });
      expect(built.systemPrompt).toContain(
        `recognizability (0-${RUBRIC_WEIGHTS.recognizability})`,
      );
      expect(built.systemPrompt).toContain(
        `keyVisualFeatures (0-${RUBRIC_WEIGHTS.keyVisualFeatures})`,
      );
      expect(built.systemPrompt).toContain(
        `relevance (0-${RUBRIC_WEIGHTS.relevance})`,
      );
      expect(built.systemPrompt).toContain(
        `completeness (0-${RUBRIC_WEIGHTS.completeness})`,
      );
      expect(built.systemPrompt).toContain('untrusted visual evidence');
    }
  });

  it('generates a canonical HTML review pack and JSON scoring template without promoting provisional scores', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'db-review-pack-'));
    try {
      const pack = generateBenchmarkReviewPack({
        outputDir: outDir,
        now: new Date('2026-12-17T02:00:00.000Z'),
      });

      expect(pack.renderedCount).toBe(14);
      expect(pack.template.entries).toHaveLength(14);
      expect(pack.htmlPath).toBeDefined();
      expect(pack.templatePath).toBeDefined();

      // Provisional ranges are preserved as hints, never promoted to human scores
      for (const entry of pack.template.entries) {
        expect(entry.reviewStatus).toBe('pending_review');
        expect(entry.recognizability).toBeNull();
        expect(entry.keyVisualFeatures).toBeNull();
        expect(entry.relevance).toBeNull();
        expect(entry.completeness).toBeNull();
        expect(entry.totalScore).toBeNull();
      }

      const html = readFileSync(pack.htmlPath!, 'utf8');
      expect(html).toContain('data:image/png;base64,');
      expect(html).toContain('bench_house_clear_easy');
      expect(html).toContain('bench_blank_easy');
      expect(html).toContain('Blank canvas (no strokes — deterministic 0)');

      const parsedTemplate = humanReviewExportSchema.parse(
        JSON.parse(readFileSync(pack.templatePath!, 'utf8')),
      );
      expect(parsedTemplate.entries).toHaveLength(14);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('validates component-sum equality on human review import and separates human vs provisional metrics', () => {
    const template = buildHumanReviewTemplate(
      BENCHMARK_DATASET_V1,
      new Date('2026-12-17T02:00:00.000Z'),
    );

    // Mismatched totalScore must fail validation
    const invalidExport = {
      ...template,
      entries: template.entries.map((e, idx) =>
        idx === 0
          ? {
              ...e,
              recognizability: 30,
              keyVisualFeatures: 20,
              relevance: 10,
              completeness: 10,
              totalScore: 80, // sum is 70, not 80
              reasoning: 'Clear house',
              confidence: 'high' as const,
              reviewStatus: 'reviewed' as const,
            }
          : e,
      ),
    };
    expect(humanReviewExportSchema.safeParse(invalidExport).success).toBe(
      false,
    );

    // Valid reviewed entry promotes only that case to manually_reviewed
    const validExport = {
      ...template,
      entries: template.entries.map((e) =>
        e.caseId === 'bench_house_clear_easy'
          ? {
              ...e,
              recognizability: 36,
              keyVisualFeatures: 26,
              relevance: 14,
              completeness: 14,
              totalScore: 90,
              reasoning: 'Clear house with walls, roof, door, and window.',
              confidence: 'high' as const,
              reviewStatus: 'reviewed' as const,
            }
          : e,
      ),
    };

    const updatedDataset = applyHumanReviewsToDataset(
      BENCHMARK_DATASET_V1,
      validExport,
    );
    const houseCase = updatedDataset.cases.find(
      (c) => c.caseId === 'bench_house_clear_easy',
    );
    const catCase = updatedDataset.cases.find(
      (c) => c.caseId === 'bench_cat_simple_easy',
    );
    expect(houseCase?.labelStatus).toBe('manually_reviewed');
    expect(houseCase?.referenceScore).toBe(90);
    // Unreviewed provisional case remains provisional
    expect(catCase?.labelStatus).toBe('provisional');
    expect(catCase?.referenceScore).toBeNull();
  });

  it('imports human-review-export.json into BENCHMARK_DATASET_V1_REVIEWED, preserves provisional ranges & component details, and rejects invalid/unknown/duplicate exports', async () => {
    const rawExport = JSON.parse(
      readFileSync(join(process.cwd(), 'human-review-export.json'), 'utf8'),
    );
    expect(humanReviewExportSchema.parse(rawExport)).toEqual(
      HUMAN_REVIEW_EXPORT_V1,
    );

    expect(BENCHMARK_DATASET_V1.datasetVersion).toBe('v1');
    expect(BENCHMARK_DATASET_V1_REVIEWED.datasetVersion).toBe('v1-reviewed');
    expect(BENCHMARK_DATASET_V1_REVIEWED.cases).toHaveLength(14);
    expect(
      BENCHMARK_DATASET_V1_REVIEWED.cases.filter(
        (c) => c.labelStatus === 'manually_reviewed',
      ),
    ).toHaveLength(14);
    expect(
      BENCHMARK_DATASET_V1_REVIEWED.cases.filter(
        (c) => c.labelStatus === 'provisional',
      ),
    ).toHaveLength(0);
    expect(
      BENCHMARK_DATASET_V1_REVIEWED.cases.filter(
        (c) => c.labelStatus === 'unlabelled',
      ),
    ).toHaveLength(0);

    // Original provisional range and imported component breakdown are preserved verbatim
    const catSimple = BENCHMARK_DATASET_V1_REVIEWED.cases.find(
      (c) => c.caseId === 'bench_cat_simple_easy',
    );
    expect(catSimple?.referenceScore).toBe(40);
    expect(catSimple?.referenceScoreRange).toEqual({ min: 70, max: 95 });
    expect(catSimple?.referenceRangeStatus).toBe('provisional');
    expect(catSimple?.humanReview).toEqual({
      recognizability: 20,
      keyVisualFeatures: 10,
      relevance: 8,
      completeness: 2,
      totalScore: 40,
      reasoning: 'This cat lakes facial features',
      confidence: 'high',
      reviewedAt: '2026-12-16T20:42:54.122Z',
    });

    // Runner defaults to BENCHMARK_DATASET_V1_REVIEWED and excludes blank from MAE
    const defaultRun = await runJudgeBenchmark({
      judge: {
        modelId: MODEL_ID,
        rubricVersion: JUDGE_PROMPT_VERSION,
        evaluateSubmission: vi.fn(async (req) => ({
          modelId: MODEL_ID,
          rubricVersion: JUDGE_PROMPT_VERSION,
          score: {
            submissionId: req.submission.submissionId,
            guestId: req.submission.guestId,
            totalScore: req.submission.isBlank ? 0 : 50,
            breakdown: req.submission.isBlank
              ? {
                  recognizabilityScore: 0,
                  keyFeaturesScore: 0,
                  relevanceScore: 0,
                  completenessScore: 0,
                }
              : {
                  recognizabilityScore: 20,
                  keyFeaturesScore: 15,
                  relevanceScore: 8,
                  completenessScore: 7,
                },
          },
        })),
        evaluateRound: vi.fn(),
      },
      mode: 'mocked',
    });
    expect(defaultRun.run.datasetVersion).toBe('v1-reviewed');
    expect(defaultRun.run.metrics.maeSampleCount).toBe(13);
    expect(defaultRun.run.metrics.blankCount).toBe(1);
    expect(defaultRun.run.metrics.blankZeroComplianceRate).toBe(1);
    expect(defaultRun.run.metrics.humanRangeSampleCount).toBe(0);
    expect(defaultRun.run.metrics.humanRangeAgreementRate).toBeNull();
    expect(defaultRun.run.metrics.provisionalRangeSampleCount).toBe(11);
    expect(defaultRun.run.metrics.provisionalRangeAgreementRate).not.toBeNull();

    // Explicitly human-reviewed ranges are counted separately from provisional ranges
    const withOneHumanRange = {
      ...BENCHMARK_DATASET_V1_REVIEWED,
      cases: BENCHMARK_DATASET_V1_REVIEWED.cases.map((c) =>
        c.caseId === 'bench_house_clear_easy'
          ? {
              ...c,
              referenceScoreRange: { min: 45, max: 55 },
              referenceRangeStatus: 'manually_reviewed' as const,
            }
          : c,
      ),
    };
    const explicitRangeRun = await runJudgeBenchmark({
      judge: {
        modelId: MODEL_ID,
        rubricVersion: JUDGE_PROMPT_VERSION,
        evaluateSubmission: vi.fn(async (req) => ({
          modelId: MODEL_ID,
          rubricVersion: JUDGE_PROMPT_VERSION,
          score: {
            submissionId: req.submission.submissionId,
            guestId: req.submission.guestId,
            totalScore: req.submission.isBlank ? 0 : 50,
            breakdown: req.submission.isBlank
              ? {
                  recognizabilityScore: 0,
                  keyFeaturesScore: 0,
                  relevanceScore: 0,
                  completenessScore: 0,
                }
              : {
                  recognizabilityScore: 20,
                  keyFeaturesScore: 15,
                  relevanceScore: 8,
                  completenessScore: 7,
                },
          },
        })),
        evaluateRound: vi.fn(),
      },
      dataset: withOneHumanRange,
      mode: 'mocked',
    });
    expect(explicitRangeRun.run.metrics.humanRangeSampleCount).toBe(1);
    expect(explicitRangeRun.run.metrics.humanRangeAgreementRate).toBe(1);
    expect(explicitRangeRun.run.metrics.provisionalRangeSampleCount).toBe(10);

    // Reject duplicate caseIds
    expect(() =>
      applyHumanReviewsToDataset(BENCHMARK_DATASET_V1, {
        ...HUMAN_REVIEW_EXPORT_V1,
        entries: [
          HUMAN_REVIEW_EXPORT_V1.entries[0]!,
          HUMAN_REVIEW_EXPORT_V1.entries[0]!,
        ],
      }),
    ).toThrow(/Duplicate caseId/);

    // Reject unknown caseIds
    expect(() =>
      applyHumanReviewsToDataset(BENCHMARK_DATASET_V1, {
        ...HUMAN_REVIEW_EXPORT_V1,
        entries: [
          {
            ...HUMAN_REVIEW_EXPORT_V1.entries[0]!,
            caseId: 'bench_does_not_exist',
          },
        ],
      }),
    ).toThrow(/Unknown caseId/);

    // Reject mismatched case metadata
    expect(() =>
      applyHumanReviewsToDataset(BENCHMARK_DATASET_V1, {
        ...HUMAN_REVIEW_EXPORT_V1,
        entries: [
          {
            ...HUMAN_REVIEW_EXPORT_V1.entries[0]!,
            targetWord: 'wrong_word',
          },
        ],
      }),
    ).toThrow(/Mismatched case metadata/);
  });
});
