import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import { errorHandler } from '../dist/middleware/errorHandler.js';
import {
  createRequireGuestAuth,
  getAuthenticatedGuest,
} from '../dist/middleware/requireGuestAuth.js';
import type { GuestPrismaClient } from '../dist/modules/guest/guest.service.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  GUEST_SESSION_TTL_MS,
} from '../dist/modules/guest/guest.tokens.js';
import {
  createSocketServer,
  type TypedSocketServer,
} from '../dist/sockets/index.js';

interface StoredGuest {
  id: string;
  username: string;
  avatar: string;
  sessionTokenHash: string;
  createdAt: Date;
  updatedAt: Date;
  lastSeenAt: Date;
}

function createInMemoryGuestPrisma() {
  const guests = new Map<string, StoredGuest>();
  let nextId = 1;

  const prisma = {
    guest: {
      findUnique: vi.fn(
        async ({ where }: { where: { sessionTokenHash: string } }) => {
          for (const guest of guests.values()) {
            if (guest.sessionTokenHash === where.sessionTokenHash) {
              return { ...guest };
            }
          }
          return null;
        },
      ),
      create: vi.fn(
        async ({
          data,
        }: {
          data: {
            username: string;
            avatar: string;
            sessionTokenHash: string;
            lastSeenAt: Date;
          };
        }) => {
          const now = new Date();
          const record: StoredGuest = {
            id: `guest_${nextId++}`,
            username: data.username,
            avatar: data.avatar,
            sessionTokenHash: data.sessionTokenHash,
            createdAt: now,
            updatedAt: now,
            lastSeenAt: data.lastSeenAt,
          };
          guests.set(record.id, record);
          return { ...record };
        },
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: { lastSeenAt: Date };
        }) => {
          const existing = guests.get(where.id);
          if (!existing) {
            throw new Error('Guest not found');
          }
          const updated: StoredGuest = {
            ...existing,
            lastSeenAt: data.lastSeenAt,
            updatedAt: new Date(),
          };
          guests.set(existing.id, updated);
          return { ...updated };
        },
      ),
    },
  };

  return {
    prisma: prisma as unknown as GuestPrismaClient,
    guests,
  };
}

describe('HTTP and Socket.IO guest authentication', () => {
  let activeHttpServer: HttpServer | null = null;
  let activeIo: TypedSocketServer | null = null;
  const activeClients: Socket[] = [];
  let db: ReturnType<typeof createInMemoryGuestPrisma>;

  beforeEach(() => {
    db = createInMemoryGuestPrisma();
  });

  afterEach(async () => {
    while (activeClients.length > 0) {
      activeClients.pop()?.disconnect();
    }

    const io = activeIo;
    const httpServer = activeHttpServer;
    activeIo = null;
    activeHttpServer = null;

    const wasListening = Boolean(httpServer?.listening);

    if (io) {
      await new Promise<void>((resolve, reject) => {
        io.close((err) => {
          if (
            err &&
            (wasListening ||
              (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING')
          ) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    } else if (httpServer && wasListening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  async function startAuthServer() {
    const app = createApp({
      clientOrigin: 'http://localhost:5173',
      isProduction: false,
      prisma: db.prisma,
    });

    const requireGuestAuth = createRequireGuestAuth({
      isProduction: false,
      prisma: db.prisma,
    });

    app.get('/api/test-protected', requireGuestAuth, (req, res) => {
      const guest = getAuthenticatedGuest(req);
      res.status(200).json({ guest });
    });

    // Re-register errorHandler after the test protected route
    app.use(errorHandler);

    const httpServer = createServer(app);
    activeHttpServer = httpServer;

    const io = createSocketServer(httpServer, {
      clientOrigin: 'http://localhost:5173',
      prisma: db.prisma,
    });
    activeIo = io;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        httpServer.off('error', onError);
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(0, '127.0.0.1');
    });

    const address = httpServer.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      io,
    };
  }

  async function createSessionCookie(baseUrl: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Auth_Player', avatar: 'brush' }),
    });
    expect(res.status).toBe(201);
    return res.headers.get('set-cookie')!.split(';')[0]!;
  }

  function connectWithOptions(
    baseUrl: string,
    options: { cookie?: string; auth?: Record<string, unknown> } = {},
  ): Promise<Socket> {
    const socket = connectSocketClient(baseUrl, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: options.cookie ? { Cookie: options.cookie } : undefined,
      auth: options.auth,
    });
    activeClients.push(socket);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for socket connection result'));
      }, 5_000);

      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });

      socket.once('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      socket.connect();
    });
  }

  it('authenticates valid HTTP requests and ignores spoofed client guest IDs', async () => {
    const { baseUrl } = await startAuthServer();
    const cookie = await createSessionCookie(baseUrl);

    const res = await fetch(`${baseUrl}/api/test-protected?guestId=spoofed`, {
      headers: {
        Cookie: cookie,
        'x-guest-id': 'spoofed-header-id',
      },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      guest: {
        guestId: 'guest_1',
        username: 'Auth_Player',
        avatar: 'brush',
      },
    });
    expect(res.headers.get('set-cookie')).toContain(
      `${GUEST_SESSION_COOKIE_NAME}=`,
    );
  });

  it('rejects missing, invalid, malformed, spoofed, and expired HTTP sessions with 401', async () => {
    const { baseUrl } = await startAuthServer();

    const missing = await fetch(`${baseUrl}/api/test-protected`, {
      headers: { 'x-guest-id': 'spoofed-id' },
    });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
    });
    expect(missing.headers.get('set-cookie')).toBeNull();

    const invalid = await fetch(`${baseUrl}/api/test-protected`, {
      headers: { Cookie: `${GUEST_SESSION_COOKIE_NAME}=unknown-token` },
    });
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get('set-cookie')).toContain('Max-Age=0');

    const malformed = await fetch(`${baseUrl}/api/test-protected`, {
      headers: { Cookie: `${GUEST_SESSION_COOKIE_NAME}=%E0%A4%A` },
    });
    expect(malformed.status).toBe(401);

    const cookie = await createSessionCookie(baseUrl);
    db.guests.get('guest_1')!.lastSeenAt = new Date(
      Date.now() - GUEST_SESSION_TTL_MS - 1_000,
    );

    const expired = await fetch(`${baseUrl}/api/test-protected`, {
      headers: { Cookie: cookie },
    });
    expect(expired.status).toBe(401);
    expect(expired.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('keeps public endpoints accessible without authentication', async () => {
    const { baseUrl } = await startAuthServer();

    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);

    const session = await fetch(`${baseUrl}/api/guest/session`);
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({ guest: null });
  });

  it('authenticates Socket.IO handshakes via cookie, attaches socket.data.guest, and ignores spoofed auth payloads', async () => {
    const { baseUrl, io } = await startAuthServer();
    const cookie = await createSessionCookie(baseUrl);

    let serverObservedGuest: unknown = null;
    io.on('connection', (socket) => {
      serverObservedGuest = socket.data.guest;
    });

    const client = await connectWithOptions(baseUrl, {
      cookie,
      auth: { guestId: 'spoofed-socket-id' },
    });

    expect(client.connected).toBe(true);
    expect(serverObservedGuest).toEqual({
      guestId: 'guest_1',
      username: 'Auth_Player',
      avatar: 'brush',
    });
  });

  it('rejects unauthenticated, invalid, spoofed, and expired Socket.IO handshakes consistently with HTTP', async () => {
    const { baseUrl } = await startAuthServer();

    await expect(
      connectWithOptions(baseUrl, { auth: { guestId: 'spoofed-id' } }),
    ).rejects.toThrow('UNAUTHORIZED');

    await expect(
      connectWithOptions(baseUrl, {
        cookie: `${GUEST_SESSION_COOKIE_NAME}=invalid-token`,
      }),
    ).rejects.toThrow('UNAUTHORIZED');

    const cookie = await createSessionCookie(baseUrl);
    db.guests.get('guest_1')!.lastSeenAt = new Date(
      Date.now() - GUEST_SESSION_TTL_MS - 1_000,
    );

    // Same expired session fails both HTTP and Socket.IO
    const httpRes = await fetch(`${baseUrl}/api/test-protected`, {
      headers: { Cookie: cookie },
    });
    expect(httpRes.status).toBe(401);

    await expect(connectWithOptions(baseUrl, { cookie })).rejects.toThrow(
      'UNAUTHORIZED',
    );
  });
});
