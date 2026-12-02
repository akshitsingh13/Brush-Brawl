import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  ROOM_CODE_REGEX,
  roomResponseSchema,
} from '@draw-battle/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type { GuestPrismaClient } from '../dist/modules/guest/guest.service.js';
import { generateRoomCode } from '../dist/modules/rooms/room.code.js';
import {
  DEFAULT_ROOM_SETTINGS,
  MAX_ROOM_CODE_ATTEMPTS,
  createRoom,
  type RoomsPrismaClient,
} from '../dist/modules/rooms/rooms.service.js';

interface StoredGuest {
  id: string;
  username: string;
  avatar: string;
  sessionTokenHash: string;
  createdAt: Date;
  updatedAt: Date;
  lastSeenAt: Date;
}

interface StoredRoom {
  id: string;
  code: string;
  hostId: string;
  status: string;
  joinOpen: boolean;
  difficulty: string;
  rounds: number;
  roundDurationSeconds: number;
  lastActivityAt: Date;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredMembership {
  id: string;
  roomId: string;
  guestId: string;
  isReady: boolean;
  joinedAt: Date;
  leftAt: Date | null;
}

function createRoomCodeP2002Error() {
  return Object.assign(new Error('Unique constraint failed on code'), {
    code: 'P2002',
    meta: { target: ['code'] },
  });
}

function createInMemoryRoomsPrisma() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships = new Map<string, StoredMembership>();
  let nextGuestId = 1;
  let nextRoomId = 1;
  let nextMembershipId = 1;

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
            id: `guest_${nextGuestId++}`,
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
    room: {
      create: vi.fn(
        async ({
          data,
        }: {
          data: {
            code: string;
            hostId: string;
            status: string;
            joinOpen: boolean;
            difficulty: string;
            rounds: number;
            roundDurationSeconds: number;
            memberships: {
              create: {
                guestId: string;
                isReady: boolean;
              };
            };
          };
        }) => {
          // Enforce active room-code partial unique index (closedAt === null)
          for (const existing of rooms.values()) {
            if (existing.closedAt === null && existing.code === data.code) {
              throw createRoomCodeP2002Error();
            }
          }

          const now = new Date();
          const room: StoredRoom = {
            id: `room_${nextRoomId++}`,
            code: data.code,
            hostId: data.hostId,
            status: data.status,
            joinOpen: data.joinOpen,
            difficulty: data.difficulty,
            rounds: data.rounds,
            roundDurationSeconds: data.roundDurationSeconds,
            lastActivityAt: now,
            closedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          rooms.set(room.id, room);

          const membership: StoredMembership = {
            id: `membership_${nextMembershipId++}`,
            roomId: room.id,
            guestId: data.memberships.create.guestId,
            isReady: data.memberships.create.isReady,
            joinedAt: now,
            leftAt: null,
          };
          memberships.set(membership.id, membership);

          return {
            ...room,
            memberships: [{ ...membership }],
          };
        },
      ),
    },
  };

  return {
    prisma: prisma as unknown as GuestPrismaClient & RoomsPrismaClient,
    guests,
    rooms,
    memberships,
    mocks: prisma,
  };
}

describe('generateRoomCode', () => {
  it('generates 6-character codes from ROOM_CODE_ALPHABET excluding O, 0, I, and 1', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const code = generateRoomCode();
      expect(code).toHaveLength(ROOM_CODE_LENGTH);
      expect(ROOM_CODE_REGEX.test(code)).toBe(true);
      expect(code).not.toMatch(/[O0I1]/);
      for (const ch of code) {
        expect(ROOM_CODE_ALPHABET.includes(ch)).toBe(true);
      }
      codes.add(code);
    }
    expect(codes.size).toBeGreaterThan(190);
  });
});

describe('createRoom service collision and error handling', () => {
  const host = {
    guestId: 'guest_1',
    username: 'Host_1',
    avatar: 'brush' as const,
  };

  it('retries on P2002 room-code collision and succeeds with a new code', async () => {
    const db = createInMemoryRoomsPrisma();
    const baseCreate = db.mocks.room.create;
    let calls = 0;

    db.mocks.room.create = vi.fn(async (args) => {
      calls++;
      if (calls <= 2) {
        throw createRoomCodeP2002Error();
      }
      return baseCreate(args);
    });

    const candidateCodes = ['DUP234', 'DUP567', 'ABCD89'];
    let codeIndex = 0;
    const room = await createRoom(host, undefined, {
      prisma: db.prisma,
      generateCode: () => candidateCodes[codeIndex++]!,
    });

    expect(calls).toBe(3);
    expect(room.code).toBe('ABCD89');
    expect(db.rooms.size).toBe(1);
    expect(db.memberships.size).toBe(1);
  });

  it('returns a safe AppError after five consecutive room-code collisions', async () => {
    const db = createInMemoryRoomsPrisma();
    db.mocks.room.create = vi.fn(async () => {
      throw createRoomCodeP2002Error();
    });

    await expect(
      createRoom(host, undefined, {
        prisma: db.prisma,
        generateCode: () => 'SAME23',
      }),
    ).rejects.toMatchObject({
      name: 'AppError',
      statusCode: 503,
      code: 'INTERNAL_ERROR',
      message: 'Unable to allocate a unique room code. Please try again.',
    });

    expect(db.mocks.room.create).toHaveBeenCalledTimes(MAX_ROOM_CODE_ATTEMPTS);
  });

  it('does not treat unrelated Prisma errors or unrelated P2002 constraints as code collisions', async () => {
    const db = createInMemoryRoomsPrisma();
    const unrelatedUniqueErr = Object.assign(
      new Error('Unique constraint failed on id'),
      {
        code: 'P2002',
        meta: { target: ['id'] },
      },
    );
    db.mocks.room.create = vi.fn(async () => {
      throw unrelatedUniqueErr;
    });

    await expect(
      createRoom(host, undefined, {
        prisma: db.prisma,
        generateCode: () => 'ABCD23',
      }),
    ).rejects.toBe(unrelatedUniqueErr);
    expect(db.mocks.room.create).toHaveBeenCalledTimes(1);

    const fkErr = Object.assign(new Error('Foreign key constraint failed'), {
      code: 'P2003',
    });
    db.mocks.room.create = vi.fn(async () => {
      throw fkErr;
    });

    await expect(
      createRoom(host, undefined, {
        prisma: db.prisma,
        generateCode: () => 'ABCD24',
      }),
    ).rejects.toBe(fkErr);
    expect(db.mocks.room.create).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/rooms HTTP integration', () => {
  let activeHttpServer: HttpServer | null = null;
  let db: ReturnType<typeof createInMemoryRoomsPrisma>;

  beforeEach(() => {
    db = createInMemoryRoomsPrisma();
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

  async function startRoomsServer(): Promise<string> {
    const app = createApp({
      clientOrigin: 'http://localhost:5173',
      isProduction: false,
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

  async function createGuestCookie(
    baseUrl: string,
    username = 'Room_Host',
    avatar = 'palette',
  ): Promise<string> {
    const res = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, avatar }),
    });
    expect(res.status).toBe(201);
    return res.headers.get('set-cookie')!.split(';')[0]!;
  }

  it('rejects unauthenticated room creation with 401 UNAUTHORIZED', async () => {
    const baseUrl = await startRoomsServer();

    const response = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
    });
    expect(db.rooms.size).toBe(0);
  });

  it('creates a room with default settings, host identity, and persisted membership', async () => {
    const baseUrl = await startRoomsServer();
    const cookie = await createGuestCookie(baseUrl, 'Host_Alpha', 'brush');

    const response = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(201);
    const body: unknown = await response.json();
    const parsed = roomResponseSchema.parse(body);

    expect(ROOM_CODE_REGEX.test(parsed.room.code)).toBe(true);
    expect(parsed.room.status).toBe('LOBBY');
    expect(parsed.room.joinOpen).toBe(true);
    expect(parsed.room.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    expect(parsed.room.hostId).toBe('guest_1');
    expect(parsed.room.players).toEqual([
      {
        guestId: 'guest_1',
        username: 'Host_Alpha',
        avatar: 'brush',
        isHost: true,
        isReady: false,
        connectionStatus: 'connected',
        score: 0,
      },
    ]);

    expect(db.rooms.size).toBe(1);
    expect(db.memberships.size).toBe(1);
    const storedRoom = db.rooms.get(parsed.room.id);
    expect(storedRoom?.code).toBe(parsed.room.code);
    expect(storedRoom?.hostId).toBe('guest_1');
    expect(storedRoom?.closedAt).toBeNull();

    const storedMembership = Array.from(db.memberships.values())[0];
    expect(storedMembership?.roomId).toBe(parsed.room.id);
    expect(storedMembership?.guestId).toBe('guest_1');
    expect(storedMembership?.isReady).toBe(false);
  });

  it('accepts custom valid settings and rejects invalid settings', async () => {
    const baseUrl = await startRoomsServer();
    const cookie = await createGuestCookie(baseUrl, 'Host_Beta', 'spark');

    const validRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body: JSON.stringify({
        settings: {
          difficulty: 'hard',
          rounds: 5,
          roundDurationSeconds: 180,
        },
      }),
    });

    expect(validRes.status).toBe(201);
    const validParsed = roomResponseSchema.parse(await validRes.json());
    expect(validParsed.room.settings).toEqual({
      difficulty: 'hard',
      rounds: 5,
      roundDurationSeconds: 180,
    });

    const invalidRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body: JSON.stringify({
        settings: {
          difficulty: 'easy',
          rounds: 4,
          roundDurationSeconds: 10,
        },
      }),
    });

    expect(invalidRes.status).toBe(400);
    expect(await invalidRes.json()).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
      },
    });
  });

  it('produces distinct active room codes under concurrent room creation', async () => {
    const baseUrl = await startRoomsServer();
    const cookieA = await createGuestCookie(baseUrl, 'Host_One', 'brush');
    const cookieB = await createGuestCookie(baseUrl, 'Host_Two', 'pencil');

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({}),
      }),
      fetch(`${baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieB },
        body: JSON.stringify({}),
      }),
    ]);

    expect(resA.status).toBe(201);
    expect(resB.status).toBe(201);

    const roomA = roomResponseSchema.parse(await resA.json()).room;
    const roomB = roomResponseSchema.parse(await resB.json()).room;

    expect(roomA.code).not.toBe(roomB.code);
    expect(db.rooms.size).toBe(2);
    expect(db.memberships.size).toBe(2);
  });
});
