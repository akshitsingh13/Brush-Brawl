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

export const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
export const DEFAULT_NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const DEFAULT_RUBRIC_VERSION = JUDGE_PROMPT_VERSION;
export const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

const EVALUATION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    recognizability: {
      type: 'integer',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.recognizability,
    },
    keyVisualFeatures: {
      type: 'integer',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.keyVisualFeatures,
    },
    relevance: {
      type: 'integer',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.relevance,
    },
    completeness: {
      type: 'integer',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.completeness,
    },
    totalScore: {
      type: 'integer',
      minimum: 0,
      maximum: RUBRIC_WEIGHTS.total,
    },
    reasoning: { type: 'string' },
  },
  required: [
    'recognizability',
    'keyVisualFeatures',
    'relevance',
    'completeness',
    'totalScore',
    'reasoning',
  ],
  additionalProperties: false,
} as const;

export interface NvidiaDrawingJudgeOptions {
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

const MAX_LOGGED_ERROR_BODY_CHARS = 300;
const QUOTA_EXHAUSTED_PATTERN =
  /insufficient[_\s-]?quota|quota[_\s-]?(exceeded|exhausted|limit)|out of credits|credit[s]?\s*(exhausted|depleted|balance)|billing|exceeded your current quota/i;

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
    .replace(/\s+/g, ' ')
    .trim();
  if (sanitized.length > MAX_LOGGED_ERROR_BODY_CHARS) {
    return `${sanitized.slice(0, MAX_LOGGED_ERROR_BODY_CHARS)}…`;
  }
  return sanitized;
}

function isQuotaExhaustedBody(errorBody: string): boolean {
  if (!errorBody) {
    return false;
  }
  return QUOTA_EXHAUSTED_PATTERN.test(errorBody);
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
  if (status === 400) {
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

function extractUsableContent(responseJson: unknown): string {
  if (!isPlainObject(responseJson)) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider returned a non-object response body.',
    );
  }

  const choices = responseJson.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider response did not include any choices.',
    );
  }

  const firstChoice = choices[0];
  if (!isPlainObject(firstChoice)) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider returned a malformed choice entry.',
    );
  }

  const finishReason = firstChoice.finish_reason;
  const message = firstChoice.message;
  if (!isPlainObject(message)) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider response did not include a message object.',
    );
  }

  if (
    (typeof message.refusal === 'string' &&
      message.refusal.trim().length > 0) ||
    finishReason === 'content_filter'
  ) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'PROVIDER_REFUSAL',
      'AI judging provider refused to evaluate the drawing.',
    );
  }

  if (finishReason === 'length') {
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
    finishReason !== 'stop'
  ) {
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INCOMPLETE_RESPONSE',
      'AI judging provider response ended with an incomplete finish reason.',
    );
  }

  const content = message.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    if (
      typeof message.reasoning_content === 'string' &&
      message.reasoning_content.trim().length > 0
    ) {
      throw new JudgeProviderError(
        502,
        'INTERNAL_ERROR',
        'INCOMPLETE_RESPONSE',
        'AI judging provider returned reasoning without structured output content.',
      );
    }
    throw new JudgeProviderError(
      502,
      'INTERNAL_ERROR',
      'INVALID_RESPONSE',
      'AI judging provider response did not include text content.',
    );
  }

  return content;
}

/**
 * NVIDIA NIM OpenAI-compatible vision judge adapter implementing the
 * provider-independent `DrawingJudge` contract.
 */
export class NvidiaDrawingJudgeProvider implements DrawingJudge {
  private readonly apiKey: string;
  readonly modelId: string;
  private readonly baseUrl: string;
  readonly rubricVersion: string;
  private readonly timeoutMs: number;
  private readonly artifactStore: SubmissionArtifactStore;
  private readonly fetchImpl: typeof fetch;

  constructor(options: NvidiaDrawingJudgeOptions) {
    const trimmedKey = options.apiKey?.trim() ?? '';
    if (!trimmedKey) {
      throw new AppError(
        500,
        'INTERNAL_ERROR',
        'NVIDIA_API_KEY is required when NVIDIA AI judging is enabled.',
      );
    }

    this.apiKey = trimmedKey;
    this.modelId = options.modelId?.trim() || DEFAULT_NVIDIA_MODEL;
    this.baseUrl = normalizeBaseUrl(
      options.baseUrl?.trim() || DEFAULT_NVIDIA_BASE_URL,
    );
    this.rubricVersion =
      options.rubricVersion?.trim() || DEFAULT_RUBRIC_VERSION;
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

    const builtPrompt = buildJudgePrompt({
      targetWord: request.targetWord,
      difficulty: request.difficulty,
      promptVersion: this.rubricVersion,
    });

    const payload = {
      model: this.modelId,
      messages: [
        { role: 'system', content: builtPrompt.systemPrompt },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: builtPrompt.userPrompt,
            },
            {
              type: 'image_url',
              image_url: { url: prepared.dataUri },
            },
          ],
        },
      ],
      temperature: 0.6,
      top_p: 0.95,
      max_tokens: 512,
      chat_template_kwargs: { enable_thinking: false },
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'drawing_evaluation',
          strict: true,
          schema: EVALUATION_JSON_SCHEMA,
        },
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
        response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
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
            '[nvidia-judge] provider error response',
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

    const content = extractUsableContent(responseJson);
    return parseAndValidateJudgeJson(content, submission);
  }
}
