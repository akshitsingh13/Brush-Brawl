import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  ApiClientError,
  createGuestSession,
  createRoom,
  fetchGuestSession,
  fetchHealth,
} from '../src/services/api.js';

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

describe('createGuestSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts to /api/guest with credentials: include and returns validated GuestIdentity', async () => {
    const guest = {
      guestId: 'guest_123',
      username: 'Artist_1',
      avatar: 'brush' as const,
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ guest }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await createGuestSession({
      username: 'Artist_1',
      avatar: 'brush',
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/guest', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Artist_1', avatar: 'brush' }),
    });
    expect(result).toEqual(guest);
  });

  it('throws typed ApiClientError when backend returns ApiErrorResponse', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Validation failed',
              details: [
                { path: 'username', message: 'Too short', code: 'custom' },
              ],
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(
      createGuestSession({ username: 'Artist_1', avatar: 'brush' }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Validation failed',
    });
  });

  it('throws ApiClientError with fallback message on non-JSON error responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Server Error', { status: 500 })),
    );

    await expect(
      createGuestSession({ username: 'Artist_1', avatar: 'brush' }),
    ).rejects.toBeInstanceOf(ApiClientError);
  });
});

describe('fetchGuestSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches /api/guest/session with credentials: include and returns guest or null', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ guest: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            guest: {
              guestId: 'guest_9',
              username: 'Sketcher_9',
              avatar: 'spark',
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    expect(await fetchGuestSession()).toBeNull();
    expect(await fetchGuestSession()).toEqual({
      guestId: 'guest_9',
      username: 'Sketcher_9',
      avatar: 'spark',
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/guest/session', {
      credentials: 'include',
    });
  });

  it('rejects malformed session payloads with ZodError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ guest: { username: 'bad' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(fetchGuestSession()).rejects.toBeInstanceOf(ZodError);
  });
});

describe('createRoom', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts to /api/rooms with credentials: include and returns validated RoomState', async () => {
    const room = {
      id: 'room_1',
      code: 'ABCD23',
      status: 'LOBBY' as const,
      settings: {
        difficulty: 'hard' as const,
        rounds: 5 as const,
        roundDurationSeconds: 90,
      },
      players: [
        {
          guestId: 'guest_1',
          username: 'Host_1',
          avatar: 'brush' as const,
          isHost: true,
          isReady: false,
          connectionStatus: 'connected' as const,
          score: 0,
        },
      ],
      hostId: 'guest_1',
      joinOpen: true,
      createdAt: '2026-12-03T00:00:00.000Z',
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ room }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await createRoom({
      settings: {
        difficulty: 'hard',
        rounds: 5,
        roundDurationSeconds: 90,
      },
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/rooms', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: {
          difficulty: 'hard',
          rounds: 5,
          roundDurationSeconds: 90,
        },
      }),
    });
    expect(result).toEqual(room);
  });

  it('throws typed ApiClientError on unauthorized or validation error responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'UNAUTHORIZED',
              message: 'Authentication required',
            },
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(createRoom()).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
    });
  });

  it('rejects malformed room response payloads with ZodError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ room: { id: 'room_1' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(createRoom()).rejects.toBeInstanceOf(ZodError);
  });
});
