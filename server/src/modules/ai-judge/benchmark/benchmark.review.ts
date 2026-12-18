import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { difficultySchema, MAX_ROUND_SCORE } from '@draw-battle/shared';
import { z } from 'zod';
import { prepareDrawingImage } from '../image-preparation.js';
import { JUDGE_PROMPT_VERSION, RUBRIC_WEIGHTS } from '../judge.prompt.js';
import { BENCHMARK_DATASET_V1 } from './benchmark.dataset.js';
import {
  benchmarkCategorySchema,
  benchmarkDatasetSchema,
  benchmarkLabelStatusSchema,
  benchmarkScoreRangeSchema,
  type BenchmarkDataset,
} from './benchmark.schema.js';

export const humanReviewConfidenceSchema = z.enum(['high', 'medium', 'low']);

export type HumanReviewConfidence = z.infer<typeof humanReviewConfidenceSchema>;

export const humanReviewStatusSchema = z.enum([
  'pending_review',
  'reviewed',
  'needs_discussion',
  'excluded',
]);

export type HumanReviewStatus = z.infer<typeof humanReviewStatusSchema>;

export const humanReviewScoreEntrySchema = z
  .object({
    caseId: z.string().trim().min(1),
    targetWord: z.string().trim().min(1),
    difficulty: difficultySchema,
    category: benchmarkCategorySchema,
    currentLabelStatus: benchmarkLabelStatusSchema,
    provisionalRange: benchmarkScoreRangeSchema.nullable(),
    recognizability: z
      .number()
      .int()
      .min(0)
      .max(RUBRIC_WEIGHTS.recognizability)
      .nullable(),
    keyVisualFeatures: z
      .number()
      .int()
      .min(0)
      .max(RUBRIC_WEIGHTS.keyVisualFeatures)
      .nullable(),
    relevance: z.number().int().min(0).max(RUBRIC_WEIGHTS.relevance).nullable(),
    completeness: z
      .number()
      .int()
      .min(0)
      .max(RUBRIC_WEIGHTS.completeness)
      .nullable(),
    totalScore: z.number().int().min(0).max(MAX_ROUND_SCORE).nullable(),
    reasoning: z.string(),
    confidence: humanReviewConfidenceSchema.nullable(),
    reviewStatus: humanReviewStatusSchema,
  })
  .superRefine((entry, ctx) => {
    const scores = [
      entry.recognizability,
      entry.keyVisualFeatures,
      entry.relevance,
      entry.completeness,
      entry.totalScore,
    ];
    const nonNullCount = scores.filter((v) => v !== null).length;

    if (entry.reviewStatus === 'reviewed') {
      if (nonNullCount !== 5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'Reviewed entries must specify all four component scores and totalScore.',
          path: ['totalScore'],
        });
        return;
      }
      if (entry.reasoning.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Reviewed entries must include short reasoning.',
          path: ['reasoning'],
        });
      }
      if (entry.confidence === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Reviewed entries must specify reviewer confidence.',
          path: ['confidence'],
        });
      }
    }

    if (nonNullCount > 0 && nonNullCount < 5) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Partial rubric scores are not allowed.',
        path: ['totalScore'],
      });
      return;
    }

    if (nonNullCount === 5) {
      const sum =
        entry.recognizability! +
        entry.keyVisualFeatures! +
        entry.relevance! +
        entry.completeness!;
      if (sum !== entry.totalScore) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Component scores sum to ${sum}, expected totalScore=${entry.totalScore}.`,
          path: ['totalScore'],
        });
      }
    }
  });

export type HumanReviewScoreEntry = z.infer<typeof humanReviewScoreEntrySchema>;

export const humanReviewExportSchema = z.object({
  datasetVersion: z.string().trim().min(1),
  promptVersion: z.string().trim().min(1),
  rubricWeights: z.object({
    recognizability: z.literal(RUBRIC_WEIGHTS.recognizability),
    keyVisualFeatures: z.literal(RUBRIC_WEIGHTS.keyVisualFeatures),
    relevance: z.literal(RUBRIC_WEIGHTS.relevance),
    completeness: z.literal(RUBRIC_WEIGHTS.completeness),
    total: z.literal(RUBRIC_WEIGHTS.total),
  }),
  generatedAt: z.iso.datetime(),
  entries: z.array(humanReviewScoreEntrySchema).min(1),
});

export type HumanReviewExport = z.infer<typeof humanReviewExportSchema>;

/**
 * Builds an unpopulated human scoring template for the benchmark dataset.
 * Never promotes provisional scores into human reference fields.
 */
export function buildHumanReviewTemplate(
  dataset: BenchmarkDataset = BENCHMARK_DATASET_V1,
  now: Date = new Date(),
): HumanReviewExport {
  return humanReviewExportSchema.parse({
    datasetVersion: dataset.datasetVersion,
    promptVersion: JUDGE_PROMPT_VERSION,
    rubricWeights: { ...RUBRIC_WEIGHTS },
    generatedAt: now.toISOString(),
    entries: dataset.cases.map((entry) => ({
      caseId: entry.caseId,
      targetWord: entry.targetWord,
      difficulty: entry.difficulty,
      category: entry.category,
      currentLabelStatus: entry.labelStatus,
      provisionalRange: entry.referenceScoreRange,
      recognizability: null,
      keyVisualFeatures: null,
      relevance: null,
      completeness: null,
      totalScore: null,
      reasoning: '',
      confidence: null,
      reviewStatus: 'pending_review',
    })),
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface GenerateBenchmarkReviewPackOptions {
  readonly dataset?: BenchmarkDataset;
  readonly outputDir?: string;
  readonly now?: Date;
}

export interface GenerateBenchmarkReviewPackResult {
  readonly html: string;
  readonly template: HumanReviewExport;
  readonly renderedCount: number;
  readonly htmlPath?: string;
  readonly templatePath?: string;
}

/**
 * Renders every benchmark case through the canonical `prepareDrawingImage`
 * pipeline and produces a self-contained HTML visual review pack plus a
 * structured JSON scoring template.
 */
export function generateBenchmarkReviewPack(
  options: GenerateBenchmarkReviewPackOptions = {},
): GenerateBenchmarkReviewPackResult {
  const dataset = options.dataset ?? BENCHMARK_DATASET_V1;
  const now = options.now ?? new Date();
  const template = buildHumanReviewTemplate(dataset, now);

  const cardsHtml = dataset.cases
    .map((entry) => {
      const prepared = prepareDrawingImage(entry.operations);
      const rangeText = entry.referenceScoreRange
        ? `${entry.referenceScoreRange.min}–${entry.referenceScoreRange.max}`
        : 'None';

      const imageHtml = prepared.isBlank
        ? '<div class="blank-box">Blank canvas (no strokes — deterministic 0)</div>'
        : `<img src="${prepared.dataUri}" alt="Canonical render for ${escapeHtml(entry.caseId)}" width="${prepared.width}" height="${prepared.height}" />`;

      return `<article class="case-card" data-case-id="${escapeHtml(entry.caseId)}">
        <header class="case-header">
          <div>
            <h2>${escapeHtml(entry.caseId)}</h2>
            <p class="meta">Target: <strong>${escapeHtml(entry.targetWord)}</strong> · Difficulty: <strong>${escapeHtml(entry.difficulty)}</strong> · Category: <code>${escapeHtml(entry.category)}</code></p>
            <p class="meta">Label Status: <span class="badge">${escapeHtml(entry.labelStatus)}</span> · Provisional Range: <strong>${escapeHtml(rangeText)}</strong></p>
          </div>
        </header>
        <p class="explanation">${escapeHtml(entry.explanation)}</p>
        <div class="canvas-wrap">${imageHtml}</div>
        <div class="scoring-grid">
          <label>Recognizability (0–40)<input type="number" min="0" max="40" data-field="recognizability" /></label>
          <label>Key Visual Features (0–30)<input type="number" min="0" max="30" data-field="keyVisualFeatures" /></label>
          <label>Relevance (0–15)<input type="number" min="0" max="15" data-field="relevance" /></label>
          <label>Completeness (0–15)<input type="number" min="0" max="15" data-field="completeness" /></label>
          <label>Total (0–100)<input type="number" min="0" max="100" readonly data-field="totalScore" /></label>
          <label>Confidence
            <select data-field="confidence">
              <option value="">-- select --</option>
              <option value="high">high</option>
              <option value="medium">medium</option>
              <option value="low">low</option>
            </select>
          </label>
          <label>Review Status
            <select data-field="reviewStatus">
              <option value="pending_review">pending_review</option>
              <option value="reviewed">reviewed</option>
              <option value="needs_discussion">needs_discussion</option>
              <option value="excluded">excluded</option>
            </select>
          </label>
          <label class="full">Short Reasoning<textarea rows="2" data-field="reasoning" placeholder="Concise human scoring rationale..."></textarea></label>
        </div>
      </article>`;
    })
    .join('\n');

  const serializedTemplate = JSON.stringify(template).replaceAll(
    '<',
    '\\u003c',
  );

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Draw Battle AI Judge — Human Benchmark Review Pack (${escapeHtml(dataset.datasetVersion)})</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #FFFDF7; color: #242238; margin: 0; padding: 24px; }
    .topbar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 2px solid #242238; }
    .btn { background: #4F46E5; color: #fff; border: 2px solid #242238; border-radius: 10px; padding: 10px 16px; font-weight: 700; cursor: pointer; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 20px; }
    .case-card { background: #fff; border: 2px solid #242238; border-radius: 16px; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
    .case-header h2 { margin: 0 0 6px; font-size: 16px; }
    .meta { margin: 2px 0; font-size: 13px; color: #4B5563; }
    .badge { background: #EEF2FF; color: #3730A3; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
    .explanation { margin: 0; font-size: 13px; background: #F9FAFB; padding: 8px 10px; border-radius: 8px; }
    .canvas-wrap { border: 1px solid #D1D5DB; border-radius: 10px; overflow: hidden; background: #fff; }
    .canvas-wrap img { display: block; width: 100%; height: auto; }
    .blank-box { height: 180px; display: flex; align-items: center; justify-content: center; color: #6B7280; font-weight: 600; }
    .scoring-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
    .scoring-grid label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 600; }
    .scoring-grid label.full { grid-column: 1 / -1; }
    .scoring-grid input, .scoring-grid select, .scoring-grid textarea { padding: 6px 8px; border: 1px solid #9CA3AF; border-radius: 6px; font-size: 13px; }
  </style>
</head>
<body>
  <header class="topbar">
    <div>
      <h1>Draw Battle — Human Benchmark Review Pack (${escapeHtml(dataset.datasetVersion)})</h1>
      <p>Rendered via canonical <code>prepareDrawingImage()</code> (${dataset.cases.length} cases). Provisional ranges are reference hints only—do not auto-promote.</p>
    </div>
    <button type="button" class="btn" id="download-json-btn">Download Human Review JSON</button>
  </header>
  <main class="grid">
    ${cardsHtml}
  </main>
  <script>
    const baseTemplate = ${serializedTemplate};
    function collectReviewExport() {
      const entries = baseTemplate.entries.map((entry) => {
        const card = document.querySelector('[data-case-id="' + entry.caseId + '"]');
        if (!card) return entry;
        const readInt = (field) => {
          const raw = card.querySelector('[data-field="' + field + '"]').value.trim();
          return raw === '' ? null : Number.parseInt(raw, 10);
        };
        const recognizability = readInt('recognizability');
        const keyVisualFeatures = readInt('keyVisualFeatures');
        const relevance = readInt('relevance');
        const completeness = readInt('completeness');
        const allPresent = [recognizability, keyVisualFeatures, relevance, completeness].every((v) => v !== null && Number.isFinite(v));
        const totalScore = allPresent ? recognizability + keyVisualFeatures + relevance + completeness : null;
        card.querySelector('[data-field="totalScore"]').value = totalScore === null ? '' : String(totalScore);
        const confRaw = card.querySelector('[data-field="confidence"]').value;
        return {
          ...entry,
          recognizability,
          keyVisualFeatures,
          relevance,
          completeness,
          totalScore,
          reasoning: card.querySelector('[data-field="reasoning"]').value.trim(),
          confidence: confRaw === '' ? null : confRaw,
          reviewStatus: card.querySelector('[data-field="reviewStatus"]').value,
        };
      });
      return { ...baseTemplate, generatedAt: new Date().toISOString(), entries };
    }
    document.querySelectorAll('.case-card input').forEach((input) => {
      input.addEventListener('input', () => collectReviewExport());
    });
    document.getElementById('download-json-btn').addEventListener('click', () => {
      const payload = collectReviewExport();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'human-review-export.json';
      a.click();
      URL.revokeObjectURL(url);
    });
  </script>
</body>
</html>`;

  let htmlPath: string | undefined;
  let templatePath: string | undefined;
  if (options.outputDir) {
    mkdirSync(options.outputDir, { recursive: true });
    htmlPath = join(options.outputDir, 'review-pack.html');
    templatePath = join(options.outputDir, 'human-review-template.json');
    writeFileSync(htmlPath, html, 'utf8');
    writeFileSync(templatePath, JSON.stringify(template, null, 2), 'utf8');
  }

  return {
    html,
    template,
    renderedCount: dataset.cases.length,
    htmlPath,
    templatePath,
  };
}

/**
 * Validates and imports completed human reviews into a copy of the dataset
 * without promoting unreviewed or provisional entries, and without silently
 * repairing invalid, duplicate, unknown, or mismatched case entries.
 */
export function applyHumanReviewsToDataset(
  dataset: BenchmarkDataset,
  rawReviewExport: unknown,
  options: { readonly targetDatasetVersion?: string } = {},
): BenchmarkDataset {
  const parsed = humanReviewExportSchema.parse(rawReviewExport);
  if (parsed.datasetVersion !== dataset.datasetVersion) {
    throw new Error(
      `Human review export datasetVersion (${parsed.datasetVersion}) does not match target dataset (${dataset.datasetVersion}).`,
    );
  }

  const datasetCaseById = new Map(dataset.cases.map((c) => [c.caseId, c]));
  const byId = new Map<string, HumanReviewScoreEntry>();

  for (const entry of parsed.entries) {
    if (byId.has(entry.caseId)) {
      throw new Error(
        `Duplicate caseId in human review export: ${entry.caseId}`,
      );
    }
    const targetCase = datasetCaseById.get(entry.caseId);
    if (!targetCase) {
      throw new Error(`Unknown caseId in human review export: ${entry.caseId}`);
    }
    if (
      entry.targetWord !== targetCase.targetWord ||
      entry.difficulty !== targetCase.difficulty ||
      entry.category !== targetCase.category
    ) {
      throw new Error(
        `Mismatched case metadata in human review export for ${entry.caseId}.`,
      );
    }
    byId.set(entry.caseId, entry);
  }

  const targetDatasetVersion =
    options.targetDatasetVersion?.trim() ||
    `${dataset.datasetVersion}-reviewed`;

  return benchmarkDatasetSchema.parse({
    ...dataset,
    datasetVersion: targetDatasetVersion,
    cases: dataset.cases.map((entry) => {
      const review = byId.get(entry.caseId);
      if (!review || review.reviewStatus !== 'reviewed') {
        return entry;
      }
      return {
        ...entry,
        labelStatus: 'manually_reviewed',
        referenceScore: review.totalScore,
        referenceRangeStatus: entry.referenceRangeStatus ?? entry.labelStatus,
        humanReview: {
          recognizability: review.recognizability!,
          keyVisualFeatures: review.keyVisualFeatures!,
          relevance: review.relevance!,
          completeness: review.completeness!,
          totalScore: review.totalScore!,
          reasoning: review.reasoning,
          confidence: review.confidence!,
          reviewedAt: parsed.generatedAt,
        },
      };
    }),
  });
}
