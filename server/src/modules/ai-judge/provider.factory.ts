import type { EnvConfig } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import type { SubmissionArtifactStore } from '../match/submissionArtifact.store.js';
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
 */
export function createConfiguredDrawingJudge(
  env: Pick<
    EnvConfig,
    'AI_PROVIDER' | 'AI_MODEL' | 'NVIDIA_API_KEY' | 'NVIDIA_BASE_URL'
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

    return new NvidiaDrawingJudgeProvider({
      apiKey: env.NVIDIA_API_KEY,
      modelId: env.AI_MODEL,
      baseUrl: env.NVIDIA_BASE_URL,
      rubricVersion: deps.rubricVersion,
      timeoutMs: deps.timeoutMs,
      artifactStore: deps.artifactStore,
      fetchImpl: deps.fetchImpl,
    });
  }

  throw new AppError(
    500,
    'INTERNAL_ERROR',
    `Unsupported AI_PROVIDER configuration.`,
  );
}
