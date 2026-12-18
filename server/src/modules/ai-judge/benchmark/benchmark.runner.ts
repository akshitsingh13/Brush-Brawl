import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildSubmissionArtifactPath,
  InMemorySubmissionArtifactStore,
} from '../../match/submissionArtifact.store.js';
import type { DrawingJudge } from '../judge.contract.js';
import { JUDGE_PROMPT_VERSION } from '../judge.prompt.js';
import { JudgeProviderError } from '../judge.schema.js';
import { BENCHMARK_DATASET_V1_REVIEWED } from './benchmark.reviewed.js';
import {
  computeBenchmarkMetrics,
  formatBenchmarkSummaryMarkdown,
} from './benchmark.metrics.js';
import {
  benchmarkRunResultSchema,
  type BenchmarkCaseResult,
  type BenchmarkDataset,
  type BenchmarkRunResult,
} from './benchmark.schema.js';

export interface RunJudgeBenchmarkOptions {
  readonly judge: DrawingJudge;
  readonly artifactStore?: InMemorySubmissionArtifactStore;
  readonly dataset?: BenchmarkDataset;
  readonly mode?: 'mocked' | 'live';
  readonly allowLiveProviderCalls?: boolean;
  readonly repeatCount?: number;
  readonly promptVersion?: string;
  readonly outputDir?: string;
  readonly now?: () => Date;
}

export interface RunJudgeBenchmarkOutput {
  readonly run: BenchmarkRunResult;
  readonly summaryMarkdown: string;
  readonly jsonPath?: string;
  readonly markdownPath?: string;
}

/**
 * Reproducible offline/manual benchmark runner for evaluating a `DrawingJudge`
 * implementation against a versioned dataset without touching live matches.
 */
export async function runJudgeBenchmark(
  options: RunJudgeBenchmarkOptions,
): Promise<RunJudgeBenchmarkOutput> {
  const mode = options.mode ?? 'mocked';
  if (mode === 'live' && options.allowLiveProviderCalls !== true) {
    throw new Error(
      'Live AI judge benchmarking requires explicit allowLiveProviderCalls=true.',
    );
  }

  const dataset = options.dataset ?? BENCHMARK_DATASET_V1_REVIEWED;
  const repeatCount = Math.max(1, Math.floor(options.repeatCount ?? 1));
  const artifactStore =
    options.artifactStore ?? new InMemorySubmissionArtifactStore();
  const modelId = options.judge.modelId?.trim() || 'unknown-model';
  const rubricVersion =
    options.judge.rubricVersion?.trim() || JUDGE_PROMPT_VERSION;
  const promptVersion = options.promptVersion?.trim() || JUDGE_PROMPT_VERSION;
  const now = options.now ?? (() => new Date());
  const runId = `bench_${randomUUID().slice(0, 8)}`;

  const results: BenchmarkCaseResult[] = [];

  for (const entry of dataset.cases) {
    const benchmarkRoomId = `bench_room_${runId}`;
    const benchmarkMatchId = `bench_match_${runId}`;
    const benchmarkRoundId = `bench_round_${entry.caseId}`;
    const benchmarkGuestId = `bench_guest_${entry.caseId}`;
    const isBlank =
      entry.expectedCharacteristics.isBlank || entry.operations.length === 0;

    let imagePath: string | null = null;
    if (!isBlank) {
      imagePath = buildSubmissionArtifactPath(
        benchmarkRoomId,
        benchmarkRoundId,
        benchmarkGuestId,
      );
      await artifactStore.saveCanonicalDrawing({
        roomId: benchmarkRoomId,
        matchId: benchmarkMatchId,
        roundId: benchmarkRoundId,
        guestId: benchmarkGuestId,
        operations: entry.operations,
      });
    }

    const attemptScores: number[] = [];
    let lastValid = true;
    let lastFailureCategory: string | null = null;
    let lastBreakdown: BenchmarkCaseResult['breakdown'] = null;
    const startMs = Date.now();

    for (let attempt = 0; attempt < repeatCount; attempt++) {
      try {
        const res = await options.judge.evaluateSubmission({
          roomId: benchmarkRoomId,
          matchId: benchmarkMatchId,
          roundId: benchmarkRoundId,
          targetWord: entry.targetWord,
          difficulty: entry.difficulty,
          modelId,
          rubricVersion,
          submission: {
            submissionId: `bench_sub_${entry.caseId}_${attempt}`,
            guestId: benchmarkGuestId,
            isBlank,
            imagePath,
          },
        });
        attemptScores.push(res.score.totalScore);
        lastBreakdown = res.score.breakdown ?? null;
        lastValid = true;
        lastFailureCategory = null;
      } catch (error) {
        lastValid = false;
        lastFailureCategory =
          error instanceof JudgeProviderError
            ? error.failureCategory
            : 'INTERNAL_ERROR';
      }
    }

    const latencyMs = Math.max(0, Date.now() - startMs);
    const meanScore =
      attemptScores.length > 0
        ? Math.round(
            attemptScores.reduce((a, b) => a + b, 0) / attemptScores.length,
          )
        : null;

    results.push({
      caseId: entry.caseId,
      targetWord: entry.targetWord,
      difficulty: entry.difficulty,
      category: entry.category,
      labelStatus: entry.labelStatus,
      valid: lastValid && meanScore !== null,
      failureCategory: lastFailureCategory,
      totalScore: meanScore,
      breakdown: lastBreakdown,
      attemptScores,
      latencyMs,
    });
  }

  const metrics = computeBenchmarkMetrics(dataset.cases, results);
  const run = benchmarkRunResultSchema.parse({
    runId,
    executedAt: now().toISOString(),
    mode,
    modelId,
    rubricVersion,
    promptVersion,
    datasetVersion: dataset.datasetVersion,
    repeatCount,
    results,
    metrics,
  });

  const summaryMarkdown = formatBenchmarkSummaryMarkdown(run);

  let jsonPath: string | undefined;
  let markdownPath: string | undefined;
  if (options.outputDir) {
    mkdirSync(options.outputDir, { recursive: true });
    jsonPath = join(options.outputDir, `${runId}.json`);
    markdownPath = join(options.outputDir, `${runId}.md`);
    writeFileSync(jsonPath, JSON.stringify(run, null, 2), 'utf8');
    writeFileSync(markdownPath, summaryMarkdown, 'utf8');
  }

  return {
    run,
    summaryMarkdown,
    jsonPath,
    markdownPath,
  };
}
