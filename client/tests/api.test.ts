import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  ApiClientError,
  acceptHostTransfer,
  approveJoinRequest,
  createGuestSession,
  createRoom,
  declineHostTransfer,
  fetchCurrentRoom,
  fetchGuestSession,
  fetchHealth,
  fetchLobbyChat,
  kickPlayer,
  leaveRoom,
  regenerateRoomCode,
  rejectJoinRequest,
  requestHostTransfer,
  requestJoinRoom,
  sendLobbyChat,
  setPlayerReady,
  setRoomJoinOpen,
  submitChatReport,
  updateRoomSettings,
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

describe('M1.6a room API helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sampleRoom = {
    id: 'room_1',
    code: 'ABCD23',
    status: 'LOBBY' as const,
    settings: {
      difficulty: 'medium' as const,
      rounds: 3 as const,
      roundDurationSeconds: 60,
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

  it('supports fetchCurrentRoom, updateRoomSettings, and all room/host mutations', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ room: null }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ room: sampleRoom }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            joinRequest: {
              requestId: 'req_1',
              roomId: 'room_1',
              roomCode: 'ABCD23',
              requester: {
                guestId: 'guest_2',
                username: 'Guest_2',
                avatar: 'pencil',
              },
              status: 'PENDING',
              createdAt: '2026-12-03T00:00:00.000Z',
              expiresAt: '2026-12-03T00:00:30.000Z',
            },
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            joinRequest: {
              requestId: 'req_1',
              roomId: 'room_1',
              requesterGuestId: 'guest_2',
              status: 'APPROVED',
            },
            room: sampleRoom,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            joinRequest: {
              requestId: 'req_2',
              roomId: 'room_1',
              requesterGuestId: 'guest_3',
              status: 'REJECTED',
            },
            cooldownUntil: '2026-12-03T00:02:00.000Z',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ roomId: 'room_1', closed: false, room: sampleRoom }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ kickedGuestId: 'guest_2', room: sampleRoom }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ room: sampleRoom }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ room: sampleRoom }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            room: {
              ...sampleRoom,
              settings: {
                difficulty: 'hard',
                rounds: 5,
                roundDurationSeconds: 120,
              },
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            hostTransfer: {
              transferId: 'tr_1',
              roomId: 'room_1',
              fromHostGuestId: 'guest_1',
              toGuestId: 'guest_2',
              status: 'PENDING',
              createdAt: '2026-12-03T00:00:00.000Z',
              expiresAt: '2026-12-03T00:00:30.000Z',
            },
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            hostTransfer: {
              transferId: 'tr_1',
              roomId: 'room_1',
              fromHostGuestId: 'guest_1',
              toGuestId: 'guest_2',
              status: 'ACCEPTED',
            },
            room: sampleRoom,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            hostTransfer: {
              transferId: 'tr_2',
              roomId: 'room_1',
              fromHostGuestId: 'guest_1',
              toGuestId: 'guest_2',
              status: 'DECLINED',
            },
          }),
          { status: 200 },
        ),
      );

    vi.stubGlobal('fetch', fetchMock);

    expect(await fetchCurrentRoom()).toBeNull();
    expect(await fetchCurrentRoom()).toEqual(sampleRoom);
    expect((await requestJoinRoom('ABCD23')).requestId).toBe('req_1');
    expect(
      (await approveJoinRequest('room_1', 'req_1')).joinRequest.status,
    ).toBe('APPROVED');
    expect(
      (await rejectJoinRequest('room_1', 'req_2')).joinRequest.status,
    ).toBe('REJECTED');
    expect((await leaveRoom('room_1')).roomId).toBe('room_1');
    expect((await kickPlayer('room_1', 'guest_2')).kickedGuestId).toBe(
      'guest_2',
    );
    expect((await regenerateRoomCode('room_1')).id).toBe('room_1');
    expect((await setRoomJoinOpen('room_1', false)).id).toBe('room_1');
    expect(
      (
        await updateRoomSettings('room_1', {
          difficulty: 'hard',
          rounds: 5,
          roundDurationSeconds: 120,
        })
      ).settings.difficulty,
    ).toBe('hard');
    expect((await requestHostTransfer('room_1', 'guest_2')).transferId).toBe(
      'tr_1',
    );
    expect(
      (await acceptHostTransfer('room_1', 'tr_1')).hostTransfer.status,
    ).toBe('ACCEPTED');
    expect(
      (await declineHostTransfer('room_1', 'tr_2')).hostTransfer.status,
    ).toBe('DECLINED');
  });

  it('throws ApiClientError on non-2xx responses from room endpoints', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'FORBIDDEN',
              message: 'Only the room host can update room settings.',
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(
      updateRoomSettings('room_1', {
        difficulty: 'easy',
        rounds: 3,
        roundDurationSeconds: 60,
      }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 403,
      code: 'FORBIDDEN',
    });
  });
});

describe('M1.7 ready & chat API helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts readiness state to /api/rooms/:roomId/ready and parses room response', async () => {
    const room = {
      id: 'room_1',
      code: 'ABCD23',
      status: 'LOBBY',
      settings: {
        difficulty: 'medium',
        rounds: 3,
        roundDurationSeconds: 60,
      },
      players: [
        {
          guestId: 'guest_1',
          username: 'HostOne',
          avatar: 'brush',
          isHost: true,
          isReady: true,
          connectionStatus: 'connected',
          score: 0,
        },
      ],
      hostId: 'guest_1',
      joinOpen: true,
      createdAt: '2026-12-03T00:00:00.000Z',
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ room }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const updated = await setPlayerReady('room_1', true);
    expect(updated).toEqual(room);
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms/room_1/ready', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isReady: true }),
    });
  });

  it('fetches and sends lobby chat messages and surfaces 429 rate-limit errors', async () => {
    const sampleMsg = {
      id: 'msg_1',
      roomId: 'room_1',
      senderGuestId: 'guest_1',
      senderUsername: 'HostOne',
      senderAvatar: 'brush',
      text: 'Hello!',
      createdAt: '2026-12-03T00:00:00.000Z',
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ messages: [sampleMsg] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: sampleMsg }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'RATE_LIMITED',
              message: 'Please wait a moment before sending another message.',
            },
          }),
          {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const history = await fetchLobbyChat('room_1');
    expect(history).toEqual([sampleMsg]);

    const sent = await sendLobbyChat('room_1', 'Hello!');
    expect(sent).toEqual({ message: sampleMsg });

    await expect(sendLobbyChat('room_1', 'Too fast')).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 429,
      code: 'RATE_LIMITED',
    });
  });

  it('submits chat reports and surfaces 409 duplicate-report errors', async () => {
    const report = {
      id: 'rep_1',
      roomId: 'room_1',
      messageId: 'msg_1',
      reason: 'spam',
      createdAt: '2026-12-03T00:00:00.000Z',
      expiresAt: '2027-01-02T00:00:00.000Z',
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ report }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'CONFLICT',
              message: 'You have already reported this message.',
            },
          }),
          {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const created = await submitChatReport('room_1', 'msg_1', 'spam');
    expect(created).toEqual({ report });
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms/room_1/reports', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: 'msg_1', reason: 'spam' }),
    });

    await expect(
      submitChatReport('room_1', 'msg_1', 'harassment'),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 409,
      code: 'CONFLICT',
    });
  });
});
