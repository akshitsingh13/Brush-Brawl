import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { fetchHealth } from '../src/services/api.js';

describe('fetchHealth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches /health and returns a validated HealthResponse on 200', async () => {
    const validPayload = {
      status: 'ok' as const,
      service: 'draw-battle-server',
      timestamp: '2026-12-01T20:45:00.000Z',
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(validPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchHealth();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/health');
    expect(result).toEqual(validPayload);
  });

  it('throws a meaningful error on non-2xx HTTP responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Unavailable', { status: 503 })),
    );

    await expect(fetchHealth()).rejects.toThrow(
      'Health check failed with status 503',
    );
  });

  it('rejects when the response body is invalid JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('not-valid-json', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(fetchHealth()).rejects.toThrow(SyntaxError);
  });

  it('rejects with ZodError when JSON fails healthResponseSchema validation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: 'degraded',
            service: '',
            timestamp: 'invalid-date',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      ),
    );

    await expect(fetchHealth()).rejects.toBeInstanceOf(ZodError);
  });

  it('propagates network failures when fetch rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    );

    await expect(fetchHealth()).rejects.toThrow('Failed to fetch');
  });
});
