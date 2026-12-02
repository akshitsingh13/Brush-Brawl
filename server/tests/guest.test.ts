import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type { GuestPrismaClient } from '../dist/modules/guest/guest.service.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  GUEST_SESSION_TTL_MS,
  hashSessionToken,
} from '../dist/modules/guest/guest.tokens.js';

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
    mocks: prisma.guest,
  };
}

describe('guest HTTP endpoints', () => {
  let activeHttpServer: HttpServer | null = null;
  let db: ReturnType<typeof createInMemoryGuestPrisma>;

  beforeEach(() => {
    db = createInMemoryGuestPrisma();
  });

  afterEach(async () => {
    const httpServer = activeHttpServer;
    activeHttpServer = null;

    if (httpServer && httpServer.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  async function startGuestServer(isProduction = false): Promise<string> {
    const app = createApp({
      clientOrigin: 'http://localhost:5173',
      isProduction,
      prisma: db.prisma,
    });
    const httpServer = createServer(app);
    activeHttpServer = httpServer;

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
    return `http://127.0.0.1:${address.port}`;
  }

  it('POST /api/guest creates a guest, hashes token in DB, and sets HttpOnly cookie', async () => {
    const baseUrl = await startGuestServer(false);

    const response = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Artist_1', avatar: 'brush' }),
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      guest: { guestId: string; username: string; avatar: string };
    };
    expect(body).toEqual({
      guest: {
        guestId: 'guest_1',
        username: 'Artist_1',
        avatar: 'brush',
      },
    });

    const setCookie = response.headers.get('set-cookie');
    expect(setCookie).toBeTruthy();
    expect(setCookie).toContain(`${GUEST_SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('SameSite=Lax');

    const cookiePair = setCookie!.split(';')[0]!;
    const rawToken = decodeURIComponent(
      cookiePair.slice(`${GUEST_SESSION_COOKIE_NAME}=`.length),
    );
    const stored = db.guests.get('guest_1');
    expect(stored).toBeDefined();
    expect(stored!.sessionTokenHash).toBe(hashSessionToken(rawToken));
    expect(stored!.sessionTokenHash).not.toBe(rawToken);
  });

  it('POST /api/guest rejects invalid username/avatar and malformed JSON with 400 ApiErrorResponse', async () => {
    const baseUrl = await startGuestServer();

    const invalidUser = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ab', avatar: 'brush' }),
    });
    expect(invalidUser.status).toBe(400);
    expect(await invalidUser.json()).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        details: [{ path: 'username' }],
      },
    });

    const badJson = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad-json',
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Malformed JSON request body',
      },
    });
  });

  it('POST /api/guest returns existing guest without overwriting username or avatar when valid cookie exists', async () => {
    const baseUrl = await startGuestServer();

    const createRes = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Original_User', avatar: 'palette' }),
    });
    expect(createRes.status).toBe(201);
    const cookiePair = createRes.headers.get('set-cookie')!.split(';')[0]!;

    const secondRes = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
      },
      body: JSON.stringify({ username: 'New_Valid_Name', avatar: 'spark' }),
    });

    expect(secondRes.status).toBe(200);
    expect(await secondRes.json()).toEqual({
      guest: {
        guestId: 'guest_1',
        username: 'Original_User',
        avatar: 'palette',
      },
    });
    expect(db.guests.size).toBe(1);
    expect(db.mocks.create).toHaveBeenCalledTimes(1);
  });

  it('GET /api/guest/session returns { guest: null } when no cookie is present', async () => {
    const baseUrl = await startGuestServer();

    const response = await fetch(`${baseUrl}/api/guest/session`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ guest: null });
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('GET /api/guest/session restores a valid guest and refreshes lastSeenAt and cookie', async () => {
    const baseUrl = await startGuestServer();

    const createRes = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Sketch_Pro', avatar: 'easel' }),
    });
    const cookiePair = createRes.headers.get('set-cookie')!.split(';')[0]!;
    const initialSeen = db.guests.get('guest_1')!.lastSeenAt.getTime();

    await new Promise((r) => setTimeout(r, 15));

    const restoreRes = await fetch(`${baseUrl}/api/guest/session`, {
      headers: { Cookie: cookiePair },
    });

    expect(restoreRes.status).toBe(200);
    expect(await restoreRes.json()).toEqual({
      guest: {
        guestId: 'guest_1',
        username: 'Sketch_Pro',
        avatar: 'easel',
      },
    });
    expect(restoreRes.headers.get('set-cookie')).toContain(
      `${GUEST_SESSION_COOKIE_NAME}=`,
    );
    expect(db.guests.get('guest_1')!.lastSeenAt.getTime()).toBeGreaterThan(
      initialSeen,
    );
  });

  it('GET /api/guest/session clears invalid or expired cookies and returns { guest: null }', async () => {
    const baseUrl = await startGuestServer();

    const unknownRes = await fetch(`${baseUrl}/api/guest/session`, {
      headers: { Cookie: `${GUEST_SESSION_COOKIE_NAME}=unknown-token` },
    });
    expect(unknownRes.status).toBe(200);
    expect(await unknownRes.json()).toEqual({ guest: null });
    expect(unknownRes.headers.get('set-cookie')).toContain('Max-Age=0');

    const createRes = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Old_Guest', avatar: 'crayon' }),
    });
    const cookiePair = createRes.headers.get('set-cookie')!.split(';')[0]!;
    const stored = db.guests.get('guest_1')!;
    stored.lastSeenAt = new Date(Date.now() - GUEST_SESSION_TTL_MS - 1_000);

    const expiredRes = await fetch(`${baseUrl}/api/guest/session`, {
      headers: { Cookie: cookiePair },
    });
    expect(expiredRes.status).toBe(200);
    expect(await expiredRes.json()).toEqual({ guest: null });
    expect(expiredRes.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});
