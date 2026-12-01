import { healthResponseSchema, type HealthResponse } from '@draw-battle/shared';

/**
 * Fetches backend health status via the relative /health endpoint
 * and validates the response against the shared Zod schema.
 */
export async function fetchHealth(): Promise<HealthResponse> {
  const response = await fetch('/health');

  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`);
  }

  const data: unknown = await response.json();
  return healthResponseSchema.parse(data);
}
