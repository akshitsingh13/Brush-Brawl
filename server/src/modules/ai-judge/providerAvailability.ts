import type { JudgeFailureCategory } from './judge.schema.js';

export type ProviderAvailabilityReason =
  'QUOTA_EXHAUSTED' | 'RATE_LIMITED' | 'PROVIDER_UNAVAILABLE' | 'AUTH_FAILURE';

export interface ProviderAvailabilityStatus {
  readonly available: boolean;
  readonly reason: ProviderAvailabilityReason | null;
  readonly retryAfterAt: string | null;
  readonly message: string | null;
}

const DEFAULT_COOLDOWN_MS_BY_REASON: Readonly<
  Record<ProviderAvailabilityReason, number>
> = {
  QUOTA_EXHAUSTED: 60_000,
  RATE_LIMITED: 5_000,
  PROVIDER_UNAVAILABLE: 15_000,
  AUTH_FAILURE: 60_000,
};

function toAvailabilityReason(
  category: JudgeFailureCategory | null | undefined,
): ProviderAvailabilityReason | null {
  switch (category) {
    case 'QUOTA_EXHAUSTED':
    case 'RATE_LIMITED':
    case 'PROVIDER_UNAVAILABLE':
    case 'AUTH_FAILURE':
      return category;
    default:
      return null;
  }
}

function buildProviderMessage(
  reason: ProviderAvailabilityReason,
  retryAfterAt: string | null,
): string {
  switch (reason) {
    case 'QUOTA_EXHAUSTED':
      return retryAfterAt
        ? 'AI judging quota has been reached. Your drawings are safely saved—please try again after the cooldown.'
        : 'AI judging quota has been reached. Your drawings are safely saved—please try again later.';
    case 'RATE_LIMITED':
      return retryAfterAt
        ? 'AI judging is temporarily rate-limited. Please try again shortly.'
        : 'AI judging is busy right now. Your drawings are safely saved—please try again shortly.';
    case 'PROVIDER_UNAVAILABLE':
      return 'AI judging is temporarily unavailable. Your drawings are safely saved—please try again shortly.';
    case 'AUTH_FAILURE':
      return 'AI judging is temporarily unavailable. Your drawings are safely saved.';
  }
}

/**
 * Bounded per-process provider availability tracker.
 * Temporarily pauses manual retry calls during known quota/rate-limit/outage
 * windows without inventing recovery times when the provider omits Retry-After.
 */
export class ProviderAvailabilityTracker {
  private unavailableUntilMs: number | null = null;
  private reason: ProviderAvailabilityReason | null = null;
  private hasReliableRetryAfter = false;
  private lastMarkedUnavailableAtMs: number | null = null;

  markUnavailable(params: {
    readonly category: JudgeFailureCategory | null | undefined;
    readonly retryAfterMs?: number | null;
    readonly now?: Date;
  }): void {
    const reason = toAvailabilityReason(params.category);
    if (!reason) {
      return;
    }

    const nowMs = (params.now ?? new Date()).getTime();
    this.lastMarkedUnavailableAtMs =
      this.lastMarkedUnavailableAtMs === null
        ? nowMs
        : Math.max(this.lastMarkedUnavailableAtMs, nowMs);

    const hasReliable =
      typeof params.retryAfterMs === 'number' &&
      Number.isFinite(params.retryAfterMs) &&
      params.retryAfterMs > 0;
    const durationMs = hasReliable
      ? Math.min(Math.round(params.retryAfterMs!), 300_000)
      : DEFAULT_COOLDOWN_MS_BY_REASON[reason];

    const candidateUntil = nowMs + durationMs;
    if (
      this.unavailableUntilMs === null ||
      candidateUntil > this.unavailableUntilMs ||
      (reason === 'QUOTA_EXHAUSTED' && this.reason !== 'QUOTA_EXHAUSTED')
    ) {
      this.unavailableUntilMs = candidateUntil;
      this.reason = reason;
      this.hasReliableRetryAfter = hasReliable;
    }
  }

  markAvailable(requestStartedAtMs?: number): void {
    if (
      requestStartedAtMs !== undefined &&
      this.lastMarkedUnavailableAtMs !== null &&
      requestStartedAtMs <= this.lastMarkedUnavailableAtMs
    ) {
      return;
    }
    this.unavailableUntilMs = null;
    this.reason = null;
    this.hasReliableRetryAfter = false;
    this.lastMarkedUnavailableAtMs = null;
  }

  getStatus(now: Date = new Date()): ProviderAvailabilityStatus {
    if (this.unavailableUntilMs === null || this.reason === null) {
      return {
        available: true,
        reason: null,
        retryAfterAt: null,
        message: null,
      };
    }

    if (now.getTime() >= this.unavailableUntilMs) {
      this.markAvailable();
      return {
        available: true,
        reason: null,
        retryAfterAt: null,
        message: null,
      };
    }

    const retryAfterAt = this.hasReliableRetryAfter
      ? new Date(this.unavailableUntilMs).toISOString()
      : null;

    return {
      available: false,
      reason: this.reason,
      retryAfterAt,
      message: buildProviderMessage(this.reason, retryAfterAt),
    };
  }
}

export const defaultProviderAvailabilityTracker =
  new ProviderAvailabilityTracker();
