import type { EnvConfig } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import type { SubmissionArtifactStore } from '../match/submissionArtifact.store.js';
import { FallbackDrawingJudgeProvider } from './fallback.provider.js';
import { GeminiDrawingJudgeProvider } from './gemini.provider.js';
import type { DrawingJudge } from './judge.contract.js';
import { NvidiaDrawingJudgeProvider } from './nvidia.provider.js';

export interface CreateConfiguredDrawingJudgeDeps {
  readonly artifactStore?: SubmissionArtifactStore;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly rubricVersion?: string;
}

/**
 * Selects and instantiates the configured backend `DrawingJudge` adapter
 * without exposing provider selection or credentials to game-engine modules.
 *
 * When `AI_PROVIDER` is `nvidia` and `GEMINI_API_KEY` is configured, wraps
 * NVIDIA (primary) with Gemini (fallback) behind the same `DrawingJudge`
 * boundary.
 */
export function createConfiguredDrawingJudge(
  env: Pick<
    EnvConfig,
    | 'AI_PROVIDER'
    | 'AI_MODEL'
    | 'NVIDIA_API_KEY'
    | 'NVIDIA_BASE_URL'
    | 'GEMINI_API_KEY'
    | 'GEMINI_MODEL'
  >,
  deps: CreateConfiguredDrawingJudgeDeps = {},
): DrawingJudge | undefined {
  if (!env.AI_PROVIDER || env.AI_PROVIDER === 'disabled') {
    return undefined;
  }

  if (env.AI_PROVIDER === 'nvidia') {
    if (!env.NVIDIA_API_KEY) {
      throw new AppError(
        500,
        'INTERNAL_ERROR',
        'NVIDIA_API_KEY is required when AI_PROVIDER is nvidia.',
      );
    }

    const primary = new NvidiaDrawingJudgeProvider({
      apiKey: env.NVIDIA_API_KEY,
      modelId: env.AI_MODEL,
      baseUrl: env.NVIDIA_BASE_URL,
      rubricVersion: deps.rubricVersion,
      timeoutMs: deps.timeoutMs,
      artifactStore: deps.artifactStore,
      fetchImpl: deps.fetchImpl,
    });

    if (env.GEMINI_API_KEY) {
      const fallback = new GeminiDrawingJudgeProvider({
        apiKey: env.GEMINI_API_KEY,
        modelId: env.GEMINI_MODEL,
        rubricVersion: deps.rubricVersion,
        timeoutMs: deps.timeoutMs,
        artifactStore: deps.artifactStore,
        fetchImpl: deps.fetchImpl,
      });

      return new FallbackDrawingJudgeProvider({
        primary,
        fallback,
        primaryProviderName: 'nvidia',
        fallbackProviderName: 'gemini',
      });
    }

    return primary;
  }

  throw new AppError(
    500,
    'INTERNAL_ERROR',
    `Unsupported AI_PROVIDER configuration.`,
  );
}
