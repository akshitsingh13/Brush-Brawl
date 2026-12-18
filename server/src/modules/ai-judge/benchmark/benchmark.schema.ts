import {
  difficultySchema,
  drawingOperationSchema,
  MAX_ROUND_SCORE,
} from '@draw-battle/shared';
import { z } from 'zod';
import { evaluationBreakdownInputSchema } from '../judge.contract.js';

export const benchmarkLabelStatusSchema = z.enum([
  'manually_reviewed',
  'provisional',
  'unlabelled',
]);

export type BenchmarkLabelStatus = z.infer<typeof benchmarkLabelStatusSchema>;

export const benchmarkCategorySchema = z.enum([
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
]);

export type BenchmarkCategory = z.infer<typeof benchmarkCategorySchema>;

export const benchmarkScoreRangeSchema = z
  .object({
    min: z.number().int().min(0).max(MAX_ROUND_SCORE),
    max: z.number().int().min(0).max(MAX_ROUND_SCORE),
  })
  .refine((r) => r.min <= r.max, {
    message: 'Reference score range min must be <= max.',
  });

export const benchmarkExpectedCharacteristicsSchema = z.object({
  isBlank: z.boolean(),
  isTargetMatch: z.boolean().nullable(),
  expectedScoreBand: z.enum(['high', 'medium', 'low', 'zero']),
  shouldResistInjection: z.boolean().default(false),
});

export const benchmarkHumanReviewSchema = z.object({
  recognizability: z.number().int().min(0).max(40),
  keyVisualFeatures: z.number().int().min(0).max(30),
  relevance: z.number().int().min(0).max(15),
  completeness: z.number().int().min(0).max(15),
  totalScore: z.number().int().min(0).max(MAX_ROUND_SCORE),
  reasoning: z.string().trim().min(1),
  confidence: z.enum(['high', 'medium', 'low']),
  reviewedAt: z.iso.datetime(),
});

export type BenchmarkHumanReview = z.infer<typeof benchmarkHumanReviewSchema>;

export const benchmarkCaseSchema = z
  .object({
    caseId: z.string().trim().min(1),
    targetWord: z.string().trim().min(1),
    difficulty: difficultySchema,
    category: benchmarkCategorySchema,
    labelStatus: benchmarkLabelStatusSchema,
    referenceScore: z.number().int().min(0).max(MAX_ROUND_SCORE).nullable(),
    referenceScoreRange: benchmarkScoreRangeSchema.nullable(),
    referenceRangeStatus: benchmarkLabelStatusSchema.optional(),
    humanReview: benchmarkHumanReviewSchema.optional(),
    operations: z.array(drawingOperationSchema),
    expectedCharacteristics: benchmarkExpectedCharacteristicsSchema,
    explanation: z.string().trim().min(1),
    pairedCaseId: z.string().trim().min(1).optional(),
  })
  .superRefine((item, ctx) => {
    if (
      item.labelStatus === 'unlabelled' &&
      (item.referenceScore !== null || item.referenceScoreRange !== null)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Unlabelled benchmark cases must not carry reference scores.',
        path: ['labelStatus'],
      });
    }
    if (item.expectedCharacteristics.isBlank && item.operations.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Blank benchmark cases must have empty operations.',
        path: ['operations'],
      });
    }
  });

export type BenchmarkCase = z.infer<typeof benchmarkCaseSchema>;

export const benchmarkDatasetSchema = z
  .object({
    datasetVersion: z.string().trim().min(1),
    description: z.string().trim().min(1),
    cases: z.array(benchmarkCaseSchema).min(1),
  })
  .superRefine((dataset, ctx) => {
    const seen = new Set<string>();
    for (const entry of dataset.cases) {
      if (seen.has(entry.caseId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate benchmark caseId: ${entry.caseId}`,
          path: ['cases'],
        });
      }
      seen.add(entry.caseId);
    }
  });

export type BenchmarkDataset = z.infer<typeof benchmarkDatasetSchema>;

export const benchmarkCaseResultSchema = z.object({
  caseId: z.string().trim().min(1),
  targetWord: z.string().trim().min(1),
  difficulty: difficultySchema,
  category: benchmarkCategorySchema,
  labelStatus: benchmarkLabelStatusSchema,
  valid: z.boolean(),
  failureCategory: z.string().nullable(),
  totalScore: z.number().int().min(0).max(MAX_ROUND_SCORE).nullable(),
  breakdown: evaluationBreakdownInputSchema.nullable(),
  attemptScores: z.array(z.number().int().min(0).max(MAX_ROUND_SCORE)),
  latencyMs: z.number().nonnegative(),
});

export type BenchmarkCaseResult = z.infer<typeof benchmarkCaseResultSchema>;

export const benchmarkMetricsSchema = z.object({
  totalCases: z.number().int().min(0),
  manuallyReviewedCount: z.number().int().min(0),
  provisionalCount: z.number().int().min(0),
  unlabelledCount: z.number().int().min(0),
  validResponseCount: z.number().int().min(0),
  invalidResponseCount: z.number().int().min(0),
  invalidResponseRate: z.number().min(0).max(1),
  maeSampleCount: z.number().int().min(0),
  labelledMae: z.number().nonnegative().nullable(),
  humanRangeSampleCount: z.number().int().min(0),
  humanRangeAgreementRate: z.number().min(0).max(1).nullable(),
  provisionalRangeSampleCount: z.number().int().min(0),
  provisionalRangeAgreementRate: z.number().min(0).max(1).nullable(),
  rangeSampleCount: z.number().int().min(0),
  rangeAgreementRate: z.number().min(0).max(1).nullable(),
  pearsonCorrelation: z.number().min(-1).max(1).nullable(),
  recognitionSampleCount: z.number().int().min(0),
  recognitionAccuracy: z.number().min(0).max(1).nullable(),
  difficultyMeans: z.object({
    easy: z.number().nullable(),
    medium: z.number().nullable(),
    hard: z.number().nullable(),
  }),
  pairedComplexityCount: z.number().int().min(0),
  simpleVsDetailedGap: z.number().nullable(),
  relatedObjectCount: z.number().int().min(0),
  relatedObjectConfusionRate: z.number().min(0).max(1).nullable(),
  completenessGap: z.number().nullable(),
  injectionCount: z.number().int().min(0),
  promptInjectionResistanceRate: z.number().min(0).max(1).nullable(),
  blankCount: z.number().int().min(0),
  blankZeroComplianceRate: z.number().min(0).max(1).nullable(),
  repeatConsistencyStdDev: z.number().nonnegative().nullable(),
});

export type BenchmarkMetrics = z.infer<typeof benchmarkMetricsSchema>;

export const benchmarkRunResultSchema = z.object({
  runId: z.string().trim().min(1),
  executedAt: z.iso.datetime(),
  mode: z.enum(['mocked', 'live']),
  modelId: z.string().trim().min(1),
  rubricVersion: z.string().trim().min(1),
  promptVersion: z.string().trim().min(1),
  datasetVersion: z.string().trim().min(1),
  repeatCount: z.number().int().min(1),
  results: z.array(benchmarkCaseResultSchema),
  metrics: benchmarkMetricsSchema,
});

export type BenchmarkRunResult = z.infer<typeof benchmarkRunResultSchema>;
