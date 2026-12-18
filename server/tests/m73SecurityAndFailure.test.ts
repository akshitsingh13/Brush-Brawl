import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { GUEST_SESSION_COOKIE_NAME } from '../src/modules/guest/guest.tokens.js';
import { cleanupExpiredReports } from '../src/modules/reports/reports.service.js';

async function startTestApp(prismaMock: Record<string, unknown>) {
  const app = createApp({
    isProduction: false,
    prisma: prismaMock as never,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe('M7.3 Security, authorization, input sanitization & retention', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  it('enforces security headers, rejects unauthenticated/forged requests, and sanitizes oversized/malformed JSON', async () => {
    const appServer = await startTestApp({
      guest: {
        findUnique: async () => null,
      },
      roomMembership: {
        findMany: async () => [],
      },
    });
    closers.push(appServer.close);

    // 1. Health check includes defensive security headers
    const healthRes = await fetch(`${appServer.baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(healthRes.headers.get('x-frame-options')).toBe('DENY');

    // 2. Unauthenticated or invalid cookie cannot access protected endpoints
    for (const [method, path] of [
      ['PATCH', '/api/guest/profile'],
      ['POST', '/api/rooms'],
      ['GET', '/api/rooms/room_1/recovery'],
      ['POST', '/api/rooms/room_1/leave'],
    ] as const) {
      const res = await fetch(`${appServer.baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${GUEST_SESSION_COOKIE_NAME}=forged-invalid-token`,
        },
        ...(method !== 'GET' ? { body: '{}' } : {}),
      });
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('UNAUTHORIZED');
    }

    // 3. Malformed JSON returns 400 VALIDATION_ERROR without stack traces
    const malformedRes = await fetch(`${appServer.baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"username":',
    });
    expect(malformedRes.status).toBe(400);
    const malformedText = await malformedRes.text();
    expect(malformedText).not.toContain('SyntaxError');
    expect(malformedText).not.toContain('at ');

    // 4. Oversized JSON payload (> 100kb default limit) returns 413 VALIDATION_ERROR, not 500
    const oversizedPayload = JSON.stringify({
      username: 'Valid_User',
      avatar: 'brush',
      padding: 'x'.repeat(150_000),
    });
    const largeRes = await fetch(`${appServer.baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    });
    expect(largeRes.status).toBe(413);
    const largeBody = (await largeRes.json()) as { error?: { code?: string } };
    expect(largeBody.error?.code).toBe('VALIDATION_ERROR');
  });

  it('ignores forged guestId in profile update payload and rejects non-member room access', async () => {
    let updatedWhereId: string | null = null;
    const appServer = await startTestApp({
      guest: {
        findUnique: async () => ({
          id: 'auth_guest_1',
          username: 'RealUser',
          avatar: 'brush',
          sessionTokenHash: 'hash',
          lastSeenAt: new Date(),
        }),
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: { username?: string; avatar?: string };
        }) => {
          if (data.username !== undefined) {
            updatedWhereId = where.id;
          }
          return {
            id: where.id,
            username: data.username ?? 'RealUser',
            avatar: data.avatar ?? 'brush',
          };
        },
      },
      roomMembership: {
        findMany: async () => [],
      },
      room: {
        findUnique: async () => null,
      },
    });
    closers.push(appServer.close);

    const profileRes = await fetch(`${appServer.baseUrl}/api/guest/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=valid-cookie`,
      },
      body: JSON.stringify({
        guestId: 'forged_victim_id',
        username: 'RenamedUser',
        avatar: 'pencil',
      }),
    });
    expect(profileRes.status).toBe(200);
    expect(updatedWhereId).toBe('auth_guest_1');

    // Non-member attempting to access another room's recovery receives 404/403
    const recoveryRes = await fetch(
      `${appServer.baseUrl}/api/rooms/other_room/recovery`,
      {
        headers: {
          Cookie: `${GUEST_SESSION_COOKIE_NAME}=valid-cookie`,
        },
      },
    );
    expect([403, 404]).toContain(recoveryRes.status);
  });

  it('deletes expired reports while preserving active reports during cleanup', async () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    let capturedWhere: unknown = null;

    const deletedCount = await cleanupExpiredReports({
      now: () => now,
      prisma: {
        report: {
          deleteMany: async ({ where }: { where: unknown }) => {
            capturedWhere = where;
            return { count: 3 };
          },
        },
      } as never,
    });

    expect(deletedCount).toBe(3);
    expect(capturedWhere).toEqual({
      expiresAt: { lte: now },
    });
  });
});
