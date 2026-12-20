import { AppError } from '../../middleware/errorHandler.js';
import {
  defaultSubmissionArtifactStore,
  type SubmissionArtifactStore,
} from '../match/submissionArtifact.store.js';
import { prepareDrawingImage } from './image-preparation.js';
import {
  evaluationResultInputSchema,
  type DrawingJudge,
  type EvaluationResultInput,
  type JudgeEvaluationRequest,
  type JudgeSubmissionInput,
  type JudgeSubmissionRequest,
  type JudgeSubmissionResult,
  type PlayerEvaluationScoreInput,
} from './judge.contract.js';
import {
  buildJudgePrompt,
  JUDGE_PROMPT_VERSION,
  RUBRIC_WEIGHTS,
} from './judge.prompt.js';
import {
  JudgeProviderError,
  parseAndValidateJudgeJson,
} from './judge.schema.js';
import { DEFAULT_REQUEST_TIMEOUT_MS } from './nvidia.provider.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta';

const MAX_LOGGED_ERROR_BODY_CHARS = 300;
const CONFIRMED_QUOTA_EXHAUSTED_PATTERN =
  /insufficient[_\s-]?quota|quota[_\s-]?(exhausted|depleted)|out of credits|credit[s]?\s*(exhausted|depleted|balance)|billing|exceeded your current quota|daily\s*(quota|limit)|per[_\s-]?day|requestsperday/i;
const TRANSIENT_RATE_LIMIT_PATTERN =
  /per[_\s-]?minute|requestsperminute|tokensperminute|per[_\s-]?second|rate[_\s-]?limit|too many requests/i;

const GEMINI_EVALUATION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    recognizability: {
      type: 'INTEGER',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.recognizability,
    },
    keyVisualFeatures: {
      type: 'INTEGER',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.keyVisualFeatures,
    },
    relevance: {
      type: 'INTEGER',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.relevance,
    },
    completeness: {
      type: 'INTEGER',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.completeness,
    },
    totalScore: {
      type: 'INTEGER',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.total,
    },
    reasoning: { type: 'STRING' },
  },
  required: [
    'recognizability',
    'keyVisualFeatures',
    'relevance',
    'completeness',
    'totalScore',
    'reasoning',
  ],
} as const;

export interface GeminiDrawingJudgeOptions {
  readonly apiKey: string;
  readonly modelId?: string;
  readonly baseUrl?: string;
  readonly rubricVersion?: string;
  readonly timeoutMs?: number;
  readonly artifactStore?: SubmissionArtifactStore;
  readonly fetchImpl?: typeof fetch;
}

function zeroScoreForSubmission(
  submission: JudgeSubmissionInput,
): PlayerEvaluationScoreInput {
  return {
    submissionId: submission.submissionId,
    guestId: submission.guestId,
    totalScore: 0,
    breakdown: {
      recognizabilityScore: 0,
      keyFeaturesScore: 0,
      relevanceScore: 0,
      completenessScore: 0,
    },
  };
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

function sanitizeErrorSnippet(rawBody: string, apiKey: string): string {
  if (!rawBody) {
    return '';
  }
  let sanitized = rawBody;
  if (apiKey) {
    sanitized = sanitized.split(apiKey).join('[REDACTED]');
  }
  sanitized = sanitized
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]')
    .replace(/AIza[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  if (sanitized.length > MAX_LOGGED_ERROR_BODY_CHARS) {
    return `${sanitized.slice(0, MAX_LOGGED_ERROR_BODY_CHARS)}…`;
  }
  return sanitized;
}

function parseRetryAfterMs(
  retryAfterHeader: string | null,
  nowMs: number = Date.now(),
): number | null {
  if (!retryAfterHeader) {
    return null;
  }
  const trimmed = retryAfterHeader.trim();
  if (!trimmed) {
    return null;
  }
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.max(Math.round(seconds * 1_000), 1_000), 300_000);
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs) && targetMs > nowMs) {
    return Math.min(Math.max(targetMs - nowMs, 1_000), 300_000);
  }
  return null;
}

function extractGeminiErrorSignals(errorBody: string): string {
  if (!errorBody) {
    return '';
  }
  const parts: string[] = [];
  try {
    const parsed: unknown = JSON.parse(errorBody);
    if (isPlainObject(parsed) && isPlainObject(parsed.error)) {
      const err = parsed.error;
      if (typeof err.message === 'string') {
        parts.push(err.message);
      }
      if (Array.isArray(err.details)) {
        for (const detail of err.details) {
          if (!isPlainObject(detail)) {
            continue;
          }
          if (typeof detail.reason === 'string') {
            parts.push(detail.reason);
          }
          if (Array.isArray(detail.violations)) {
            for (const violation of detail.violations) {
              if (!isPlainObject(violation)) {
                continue;
              }
              if (typeof violation.quotaId === 'string') {
                parts.push(violation.quotaId);
              }
              if (typeof violation.quotaMetric === 'string') {
                parts.push(violation.quotaMetric);
              }
              if (typeof violation.description === 'string') {
                parts.push(violation.description);
              }
            }
          }
        }
      }
    }
  } catch {
    return errorBody;
  }
  return parts.length > 0 ? parts.join(' ') : errorBody;
}

function isQuotaExhaustedBody(errorBody: string): boolean {
  if (!errorBody) {
    return false;
  }
  const signals = extractGeminiErrorSignals(errorBody);
  const hasConfirmedQuotaExhaustion =
    CONFIRMED_QUOTA_EXHAUSTED_PATTERN.test(signals);
  if (!hasConfirmedQuotaExhaustion) {
    return false;
  }
  // Treat per-minute / per-second rate-limit messages as transient unless
  // billing, credit depletion, or daily quota exhaustion is also present.
  const hasHardQuotaSignal =
    /insufficient[_\s-]?quota|out of credits|credit[s]?\s*(exhausted|depleted|balance)|billing|daily\s*(quota|limit)|per[_\s-]?day|requestsperday|exceeded your current quota/i.test(
      signals,
    );
  if (TRANSIENT_RATE_LIMIT_PATTERN.test(signals) && !hasHardQuotaSignal) {
    return false;
  }
  return true;
}

function mapHttpStatusToSafeError(
  status: number,
  options: {
    readonly retryAfterMs?: number | null;
    readonly errorBody?: string;
  } = {},
): JudgeProviderError {
  if (status === 401 || status === 403) {
    return new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'AUTH_FAILURE',
      'AI judging provider authentication failed.',
    );
  }
  if (status === 402) {
    return new JudgeProviderError(
      503,
      'SERVICE_UNAVAILABLE',
      'QUOTA_EXHAUSTED',
      'AI judging quota has been reached. Please try again later.',
      { retryAfterMs: options.retryAfterMs },
    );
  }
  if (status === 408) {
    return new JudgeProviderError(
      504,
      'INTERNAL_ERROR',
      'TIMEOUT',
      'AI judging provider request timed out.',
    );
  }
  if (status === 429) {
    if (isQuotaExhaustedBody(options.errorBody ?? '')) {
      return new JudgeProviderError(
        503,
        'SERVICE_UNAVAILABLE',
        'QUOTA_EXHAUSTED',
        'AI judging quota has been reached. Please try again later.',
        { retryAfterMs: options.retryAfterMs },
      );
    }
    return new JudgeProviderError(
      503,
      'RATE_LIMITED',
      'RATE_LIMITED',
      'AI judging provider rate limit exceeded. Please retry shortly.',
      { retryAfterMs: options.retryAfterMs },
    );
  }
  if (status === 400 || status === 404) {
    return new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider rejected the evaluation request.',
    );
  }
  if (status >= 500) {
    return new JudgeProviderError(
      503,
      'INTERNAL_ERROR',
      'PROVIDER_UNAVAILABLE',
      `AI judging provider returned server error (${status}).`,
      { retryAfterMs: options.retryAfterMs },
    );
  }
  return new JudgeProviderError(
    502,
    'INTERNAL_ERROR',
    'PROVIDER_UNAVAILABLE',
    `AI judging provider request failed (${status}).`,
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function extractGeminiJsonText(responseJson: unknown): string {
  if (!isPlainObject(responseJson)) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider returned a non-object response body.',
    );
  }

  const promptFeedback = responseJson.promptFeedback;
  if (isPlainObject(promptFeedback) && promptFeedback.blockReason) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'PROVIDER_REFUSAL',
      'AI judging provider refused to evaluate the drawing.',
    );
  }

  const candidates = responseJson.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider response did not include any candidates.',
    );
  }

  const first = candidates[0];
  if (!isPlainObject(first)) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider returned a malformed candidate entry.',
    );
  }

  const finishReason = first.finishReason;
  if (
    finishReason === 'SAFETY' ||
    finishReason === 'RECITATION' ||
    finishReason === 'PROHIBITED_CONTENT' ||
    finishReason === 'BLOCKLIST' ||
    finishReason === 'SPII'
  ) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'PROVIDER_REFUSAL',
      'AI judging provider refused to evaluate the drawing.',
    );
  }

  if (finishReason === 'MAX_TOKENS') {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INCOMPLETE_RESPONSE',
      'AI judging provider response was truncated before completion.',
    );
  }

  if (
    finishReason !== undefined &&
    finishReason !== null &&
    finishReason !== 'STOP'
  ) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INCOMPLETE_RESPONSE',
      'AI judging provider response ended with an incomplete finish reason.',
    );
  }

  const content = first.content;
  if (!isPlainObject(content) || !Array.isArray(content.parts)) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider response did not include content parts.',
    );
  }

  const textPart = content.parts.find(
    (part) =>
      isPlainObject(part) &&
      typeof part.text === 'string' &&
      part.text.trim().length > 0,
  );
  if (
    !textPart ||
    !isPlainObject(textPart) ||
    typeof textPart.text !== 'string'
  ) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider response did not include text content.',
    );
  }

  return textPart.text;
}

function extractPngBase64FromDataUri(dataUri: string): string {
  const prefix = 'data:image/png;base64,';
  if (!dataUri.startsWith(prefix)) {
    throw new AppError(
      500,
      'INTERNAL_ERROR',
      'Prepared drawing image is not a valid PNG data URI.',
    );
  }
  return dataUri.slice(prefix.length);
}

/**
 * Google Gemini Developer API REST adapter implementing the provider-independent
 * `DrawingJudge` contract with zero external SDK dependencies.
 */
export class GeminiDrawingJudgeProvider implements DrawingJudge {
  private readonly apiKey: string;
  readonly modelId: string;
  private readonly baseUrl: string;
  readonly rubricVersion: string;
  private readonly timeoutMs: number;
  private readonly artifactStore: SubmissionArtifactStore;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiDrawingJudgeOptions) {
    const trimmedKey = options.apiKey?.trim() ?? '';
    if (!trimmedKey) {
      throw new AppError(
        500,
        'INTERNAL_ERROR',
        'GEMINI_API_KEY is required when Gemini AI judging is enabled.',
      );
    }

    this.apiKey = trimmedKey;
    this.modelId = options.modelId?.trim() || DEFAULT_GEMINI_MODEL;
    this.baseUrl = normalizeBaseUrl(
      options.baseUrl?.trim() || DEFAULT_GEMINI_BASE_URL,
    );
    this.rubricVersion = options.rubricVersion?.trim() || JUDGE_PROMPT_VERSION;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.artifactStore =
      options.artifactStore ?? defaultSubmissionArtifactStore;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async evaluateSubmission(
    request: JudgeSubmissionRequest,
  ): Promise<JudgeSubmissionResult> {
    if (request.modelId.trim() !== this.modelId) {
      throw new AppError(
        409,
        'CONFLICT',
        `Configured judge modelId (${this.modelId}) does not match requested modelId (${request.modelId}).`,
      );
    }
    if (request.rubricVersion.trim() !== this.rubricVersion) {
      throw new AppError(
        409,
        'CONFLICT',
        `Configured judge rubricVersion (${this.rubricVersion}) does not match requested rubricVersion (${request.rubricVersion}).`,
      );
    }

    const score = await this.evaluateSingleSubmission(
      request,
      request.submission,
    );
    return {
      modelId: this.modelId,
      rubricVersion: this.rubricVersion,
      score,
      actualProvider: 'gemini',
      actualModelId: this.modelId,
      fallbackUsed: false,
      primaryFailureCategory: null,
    };
  }

  async evaluateRound(
    request: JudgeEvaluationRequest,
  ): Promise<EvaluationResultInput> {
    const [first, second] = request.submissions;
    const firstResult = await this.evaluateSubmission({
      roomId: request.roomId,
      matchId: request.matchId,
      roundId: request.roundId,
      targetWord: request.targetWord,
      difficulty: request.difficulty,
      modelId: this.modelId,
      rubricVersion: this.rubricVersion,
      submission: first,
    });
    const secondResult = await this.evaluateSubmission({
      roomId: request.roomId,
      matchId: request.matchId,
      roundId: request.roundId,
      targetWord: request.targetWord,
      difficulty: request.difficulty,
      modelId: this.modelId,
      rubricVersion: this.rubricVersion,
      submission: second,
    });

    return evaluationResultInputSchema.parse({
      roomId: request.roomId,
      matchId: request.matchId,
      roundId: request.roundId,
      modelId: this.modelId,
      rubricVersion: this.rubricVersion,
      scores: [firstResult.score, secondResult.score],
    });
  }

  private async evaluateSingleSubmission(
    request: Pick<
      JudgeEvaluationRequest,
      'roomId' | 'roundId' | 'targetWord' | 'difficulty'
    >,
    submission: JudgeSubmissionInput,
  ): Promise<PlayerEvaluationScoreInput> {
    if (submission.isBlank) {
      return zeroScoreForSubmission(submission);
    }

    if (!submission.imagePath) {
      throw new AppError(
        409,
        'CONFLICT',
        'Drawing artifact path is unavailable for evaluation.',
      );
    }

    const artifact = await this.artifactStore.getArtifact(submission.imagePath);
    if (
      !artifact ||
      artifact.roomId !== request.roomId ||
      artifact.roundId !== request.roundId ||
      artifact.guestId !== submission.guestId
    ) {
      throw new AppError(
        404,
        'NOT_FOUND',
        'Drawing artifact could not be found for evaluation.',
      );
    }

    const prepared = prepareDrawingImage(artifact.operations);
    if (prepared.isBlank) {
      return zeroScoreForSubmission(submission);
    }

    const pngBase64 = extractPngBase64FromDataUri(prepared.dataUri);
    const builtPrompt = buildJudgePrompt({
      targetWord: request.targetWord,
      difficulty: request.difficulty,
      promptVersion: this.rubricVersion,
    });

    const payload = {
      system_instruction: {
        parts: [{ text: builtPrompt.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [
            { text: builtPrompt.userPrompt },
            {
              inline_data: {
                mime_type: 'image/png',
                data: pngBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        response_mime_type: 'application/json',
        response_schema: GEMINI_EVALUATION_SCHEMA,
        temperature: 0.2,
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    let response: Response;
    let rawBody: string;
    try {
      try {
        response = await this.fetchImpl(
          `${this.baseUrl}/models/${encodeURIComponent(this.modelId)}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': this.apiKey,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          },
        );
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw new JudgeProviderError(
            504,
            'INTERNAL_ERROR',
            'TIMEOUT',
            'AI judging provider request timed out.',
          );
        }
        throw new JudgeProviderError(
          503,
          'INTERNAL_ERROR',
          'NETWORK_FAILURE',
          'Unable to reach AI judging provider.',
        );
      }

      if (!response.ok) {
        const retryAfterMs = parseRetryAfterMs(
          response.headers?.get?.('retry-after') ?? null,
        );
        let errorBody = '';
        if (
          response.status === 429 ||
          response.status === 402 ||
          response.status >= 500
        ) {
          try {
            errorBody = (await response.text()).slice(0, 2048);
          } catch {
            errorBody = '';
          }
        }
        if (response.status >= 500) {
          console.warn(
            '[gemini-judge] provider error response',
            JSON.stringify({
              status: response.status,
              modelId: this.modelId,
              retryAfterMs,
              bodySnippet: sanitizeErrorSnippet(errorBody, this.apiKey),
            }),
          );
        }
        throw mapHttpStatusToSafeError(response.status, {
          retryAfterMs,
          errorBody,
        });
      }

      try {
        rawBody = await response.text();
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw new JudgeProviderError(
            504,
            'INTERNAL_ERROR',
            'TIMEOUT',
            'AI judging provider request timed out.',
          );
        }
        throw new JudgeProviderError(
          502,
          'INTERNAL_ERROR',
          'NETWORK_FAILURE',
          'Failed to read AI judging provider response body.',
        );
      }
    } finally {
      clearTimeout(timer);
    }

    if (rawBody.trim().length === 0) {
      throw new JudgeProviderError(
        502,
        'INTERNAL_ERROR',
        'PARSE_FAILURE',
        'AI judging provider returned an empty response body.',
      );
    }

    let responseJson: unknown;
    try {
      responseJson = JSON.parse(rawBody);
    } catch {
      throw new JudgeProviderError(
        502,
        'INTERNAL_ERROR',
        'PARSE_FAILURE',
        'AI judging provider returned unreadable response JSON.',
      );
    }

    const content = extractGeminiJsonText(responseJson);
    return parseAndValidateJudgeJson(content, submission);
  }
}
