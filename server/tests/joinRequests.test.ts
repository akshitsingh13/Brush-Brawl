import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  approveJoinRequestResponseSchema,
  joinRequestResponseSchema,
  rejectJoinRequestResponseSchema,
  type GuestIdentity,
} from '@draw-battle/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type { GuestPrismaClient } from '../dist/modules/guest/guest.service.js';
import {
  JOIN_REQUEST_TTL_MS,
  JoinRequestStore,
  LOBBY_INACTIVITY_TTL_MS,
  REJECTION_COOLDOWN_MS,
} from '../dist/modules/rooms/joinRequests.store.js';
import {
  approveJoinRequest,
  rejectJoinRequest,
  requestJoinRoom,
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

function createInMemoryPrisma() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships = new Map<string, StoredMembership>();
  let nextGuestId = 1;
  let nextRoomId = 1;
  let nextMembershipId = 1;

  function buildMembershipsInclude(
    roomId: string,
    include?: {
      where?: { leftAt?: null };
      include?: { guest?: unknown };
      orderBy?: unknown;
    },
  ) {
    const list = Array.from(memberships.values())
      .filter((m) => m.roomId === roomId)
      .filter((m) =>
        include?.where?.leftAt === null ? m.leftAt === null : true,
      )
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
      .map((m) => {
        const guest = guests.get(m.guestId);
        if (include?.include?.guest) {
          return {
            ...m,
            guest: guest
              ? {
                  id: guest.id,
                  username: guest.username,
                  avatar: guest.avatar,
                }
              : null,
          };
        }
        return { ...m };
      });
    return list;
  }

  const roomDelegate = {
    create: vi.fn(
      async ({
        data,
        include,
      }: {
        data: {
          code: string;
          hostId: string;
          status: string;
          joinOpen: boolean;
          difficulty: string;
          rounds: number;
          roundDurationSeconds: number;
          memberships?: {
            create: { guestId: string; isReady: boolean };
          };
        };
        include?: { memberships?: unknown };
      }) => {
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

        if (data.memberships?.create) {
          const membership: StoredMembership = {
            id: `mem_${nextMembershipId++}`,
            roomId: room.id,
            guestId: data.memberships.create.guestId,
            isReady: data.memberships.create.isReady,
            joinedAt: now,
            leftAt: null,
          };
          memberships.set(`${room.id}:${membership.guestId}`, membership);
        }

        if (include?.memberships) {
          return {
            ...room,
            memberships: buildMembershipsInclude(room.id),
          };
        }
        return { ...room };
      },
    ),
    findFirst: vi.fn(
      async ({
        where,
        include,
      }: {
        where: { code?: string; closedAt?: null };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
      }) => {
        for (const room of rooms.values()) {
          if (where.code !== undefined && room.code !== where.code) {
            continue;
          }
          if (where.closedAt === null && room.closedAt !== null) {
            continue;
          }
          return {
            ...room,
            memberships: include?.memberships
              ? buildMembershipsInclude(room.id, include.memberships)
              : undefined,
          };
        }
        return null;
      },
    ),
    findUnique: vi.fn(
      async ({
        where,
        include,
      }: {
        where: { id: string };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
      }) => {
        const room = rooms.get(where.id);
        if (!room) {
          return null;
        }
        return {
          ...room,
          memberships: include?.memberships
            ? buildMembershipsInclude(room.id, include.memberships)
            : undefined,
        };
      },
    ),
    update: vi.fn(
      async ({
        where,
        data,
        include,
      }: {
        where: { id: string };
        data: { lastActivityAt?: Date };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
      }) => {
        const room = rooms.get(where.id);
        if (!room) {
          throw new Error(`Room ${where.id} not found`);
        }
        if (data.lastActivityAt) {
          room.lastActivityAt = data.lastActivityAt;
        }
        room.updatedAt = new Date();
        return {
          ...room,
          memberships: include?.memberships
            ? buildMembershipsInclude(room.id, include.memberships)
            : undefined,
        };
      },
    ),
  };

  const roomMembershipDelegate = {
    upsert: vi.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: { roomId_guestId: { roomId: string; guestId: string } };
        create: {
          roomId: string;
          guestId: string;
          isReady: boolean;
          joinedAt: Date;
          leftAt: Date | null;
        };
        update: {
          isReady: boolean;
          joinedAt: Date;
          leftAt: Date | null;
        };
      }) => {
        const key = `${where.roomId_guestId.roomId}:${where.roomId_guestId.guestId}`;
        const existing = memberships.get(key);
        if (existing) {
          existing.isReady = update.isReady;
          existing.joinedAt = update.joinedAt;
          existing.leftAt = update.leftAt;
          return { ...existing };
        }
        const created: StoredMembership = {
          id: `mem_${nextMembershipId++}`,
          roomId: create.roomId,
          guestId: create.guestId,
          isReady: create.isReady,
          joinedAt: create.joinedAt,
          leftAt: create.leftAt,
        };
        memberships.set(key, created);
        return { ...created };
      },
    ),
  };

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
          const created: StoredGuest = {
            id: `guest_${nextGuestId++}`,
            username: data.username,
            avatar: data.avatar,
            sessionTokenHash: data.sessionTokenHash,
            createdAt: now,
            updatedAt: now,
            lastSeenAt: data.lastSeenAt,
          };
          guests.set(created.id, created);
          return { ...created };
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
            throw new Error(`Guest ${where.id} not found`);
          }
          existing.lastSeenAt = data.lastSeenAt;
          existing.updatedAt = new Date();
          return { ...existing };
        },
      ),
    },
    room: roomDelegate,
    roomMembership: roomMembershipDelegate,
    $transaction: vi.fn(
      async <T>(
        fn: (tx: {
          room: typeof roomDelegate;
          roomMembership: typeof roomMembershipDelegate;
          $queryRaw: (
            strings: TemplateStringsArray,
            ...values: unknown[]
          ) => Promise<unknown[]>;
        }) => Promise<T>,
      ) => {
        let releaseLock: (() => void) | null = null;
        let lockedRoomId: string | null = null;
        const roomLocks = (
          prisma as unknown as {
            _roomLocks: Map<string, Promise<void>>;
          }
        )._roomLocks;

        const $queryRaw = async (
          _strings: TemplateStringsArray,
          ...values: unknown[]
        ) => {
          const roomId = String(values[0] ?? '');
          while (roomLocks.has(roomId)) {
            await roomLocks.get(roomId);
          }
          lockedRoomId = roomId;
          const lockPromise = new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
          roomLocks.set(roomId, lockPromise);
          return [{ id: roomId }];
        };

        try {
          return await fn({
            room: roomDelegate,
            roomMembership: roomMembershipDelegate,
            $queryRaw,
          });
        } finally {
          if (lockedRoomId && releaseLock) {
            roomLocks.delete(lockedRoomId);
            (releaseLock as () => void)();
          }
        }
      },
    ),
    _roomLocks: new Map<string, Promise<void>>(),
    _guests: guests,
    _rooms: rooms,
    _memberships: memberships,
  };

  return prisma;
}

function seedGuest(
  prisma: ReturnType<typeof createInMemoryPrisma>,
  id: string,
  username: string,
  avatar = 'brush',
): GuestIdentity {
  const now = new Date();
  prisma._guests.set(id, {
    id,
    username,
    avatar,
    sessionTokenHash: `hash_${id}`,
    createdAt: now,
    updatedAt: now,
    lastSeenAt: now,
  });
  return {
    guestId: id,
    username,
    avatar: avatar as GuestIdentity['avatar'],
  };
}

function seedRoom(
  prisma: ReturnType<typeof createInMemoryPrisma>,
  overrides: Partial<StoredRoom> & { id: string; code: string; hostId: string },
): StoredRoom {
  const now = new Date();
  const room: StoredRoom = {
    status: 'LOBBY',
    joinOpen: true,
    difficulty: 'medium',
    rounds: 3,
    roundDurationSeconds: 60,
    lastActivityAt: now,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  prisma._rooms.set(room.id, room);
  prisma._memberships.set(`${room.id}:${room.hostId}`, {
    id: `mem_${room.id}_${room.hostId}`,
    roomId: room.id,
    guestId: room.hostId,
    isReady: false,
    joinedAt: now,
    leftAt: null,
  });
  return room;
}

describe('joinRequests service', () => {
  let store: JoinRequestStore;

  beforeEach(() => {
    store = new JoinRequestStore();
  });

  afterEach(() => {
    store.clearAll();
  });

  it('creates a pending join request without creating membership', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const requester = seedGuest(prisma, 'guest_2', 'PlayerTwo', 'pencil');
    const room = seedRoom(prisma, {
      id: 'room_1',
      code: 'ABC234',
      hostId: host.guestId,
    });

    const now = new Date('2026-01-01T00:00:00.000Z');
    const pending = await requestJoinRoom(requester, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      now: () => now,
    });

    expect(pending.roomId).toBe(room.id);
    expect(pending.roomCode).toBe('ABC234');
    expect(pending.requester).toEqual(requester);
    expect(pending.status).toBe('PENDING');
    expect(pending.expiresAt).toBe(
      new Date(now.getTime() + JOIN_REQUEST_TTL_MS).toISOString(),
    );
    expect(prisma._memberships.has(`${room.id}:${requester.guestId}`)).toBe(
      false,
    );
  });

  it('rejects unknown, closed, inactive (>15m), non-LOBBY, and closed-join rooms', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const requester = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const now = new Date('2026-01-01T01:00:00.000Z');

    await expect(
      requestJoinRoom(requester, 'ZZZ999', {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => now,
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    seedRoom(prisma, {
      id: 'room_closed',
      code: 'CLS234',
      hostId: host.guestId,
      closedAt: new Date('2026-01-01T00:30:00.000Z'),
    });
    await expect(
      requestJoinRoom(requester, 'CLS234', {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => now,
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    seedRoom(prisma, {
      id: 'room_stale',
      code: 'STL234',
      hostId: host.guestId,
      lastActivityAt: new Date(now.getTime() - LOBBY_INACTIVITY_TTL_MS - 1),
    });
    await expect(
      requestJoinRoom(requester, 'STL234', {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => now,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    seedRoom(prisma, {
      id: 'room_playing',
      code: 'PLY234',
      hostId: host.guestId,
      status: 'ROUND_ACTIVE',
      lastActivityAt: now,
    });
    await expect(
      requestJoinRoom(requester, 'PLY234', {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => now,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    seedRoom(prisma, {
      id: 'room_locked',
      code: 'LCK234',
      hostId: host.guestId,
      joinOpen: false,
      lastActivityAt: now,
    });
    await expect(
      requestJoinRoom(requester, 'LCK234', {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => now,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('rejects full rooms, existing members, and case-insensitive username collisions', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'Alice');
    const second = seedGuest(prisma, 'guest_2', 'Bob');
    const third = seedGuest(prisma, 'guest_3', 'Charlie');
    const now = new Date('2026-01-01T00:00:00.000Z');

    const room = seedRoom(prisma, {
      id: 'room_1',
      code: 'ABC234',
      hostId: host.guestId,
      lastActivityAt: now,
    });

    // Existing member
    await expect(
      requestJoinRoom(host, room.code, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => now,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Case-insensitive username collision
    const aliceClone = seedGuest(prisma, 'guest_4', 'aLiCe');
    await expect(
      requestJoinRoom(aliceClone, room.code, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => now,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Full room
    prisma._memberships.set(`${room.id}:${second.guestId}`, {
      id: 'mem_2',
      roomId: room.id,
      guestId: second.guestId,
      isReady: false,
      joinedAt: now,
      leftAt: null,
    });
    await expect(
      requestJoinRoom(third, room.code, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => now,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('prevents duplicate pending requests, enforces 30s expiry without cooldown, and enforces 2m rejection cooldown', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const requester = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const baseMs = new Date('2026-01-01T00:00:00.000Z').getTime();
    let nowMs = baseMs;
    const room = seedRoom(prisma, {
      id: 'room_1',
      code: 'ABC234',
      hostId: host.guestId,
      lastActivityAt: new Date(baseMs),
    });

    const req1 = await requestJoinRoom(requester, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      now: () => new Date(nowMs),
    });

    // Duplicate while pending
    await expect(
      requestJoinRoom(requester, room.code, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => new Date(nowMs + 5_000),
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Expire after 30s
    nowMs = baseMs + JOIN_REQUEST_TTL_MS;
    await expect(
      approveJoinRequest(
        host,
        { roomId: room.id, requestId: req1.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => new Date(nowMs),
        },
      ),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    // No cooldown after expiry: can immediately request again
    const req2 = await requestJoinRoom(requester, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      now: () => new Date(nowMs),
    });

    // Host rejects req2 -> 2-minute cooldown
    const rejected = await rejectJoinRequest(
      host,
      { roomId: room.id, requestId: req2.requestId },
      {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => new Date(nowMs + 1_000),
      },
    );
    expect(rejected.joinRequest.status).toBe('REJECTED');
    expect(rejected.cooldownUntil).toBe(
      new Date(nowMs + 1_000 + REJECTION_COOLDOWN_MS).toISOString(),
    );

    // Blocked during cooldown
    await expect(
      requestJoinRoom(requester, room.code, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
        now: () => new Date(nowMs + 60_000),
      }),
    ).rejects.toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });

    // Allowed after cooldown
    const req3 = await requestJoinRoom(requester, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      now: () => new Date(nowMs + 1_000 + REJECTION_COOLDOWN_MS),
    });
    expect(req3.status).toBe('PENDING');
  });

  it('authorizes host only, creates/reactivates membership on approval, and prevents concurrent over-capacity', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const requester1 = seedGuest(prisma, 'guest_2', 'PlayerTwo', 'pencil');
    const requester2 = seedGuest(prisma, 'guest_3', 'PlayerThree', 'crayon');
    const now = new Date('2026-01-01T00:00:00.000Z');

    const room = seedRoom(prisma, {
      id: 'room_1',
      code: 'ABC234',
      hostId: host.guestId,
      lastActivityAt: now,
    });

    // Prior left membership for requester1 to verify reactivation
    prisma._memberships.set(`${room.id}:${requester1.guestId}`, {
      id: 'mem_old',
      roomId: room.id,
      guestId: requester1.guestId,
      isReady: true,
      joinedAt: new Date(now.getTime() - 60_000),
      leftAt: new Date(now.getTime() - 30_000),
    });

    const req1 = await requestJoinRoom(requester1, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      now: () => now,
    });
    const req2 = await requestJoinRoom(requester2, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      now: () => now,
    });

    // Non-host cannot approve or reject
    await expect(
      approveJoinRequest(
        requester1,
        { roomId: room.id, requestId: req1.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => now,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    await expect(
      rejectJoinRequest(
        requester1,
        { roomId: room.id, requestId: req1.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => now,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // Wrong roomId cannot resolve another room's request
    const otherRoom = seedRoom(prisma, {
      id: 'room_2',
      code: 'XYZ567',
      hostId: host.guestId,
      lastActivityAt: now,
    });
    await expect(
      approveJoinRequest(
        host,
        { roomId: otherRoom.id, requestId: req1.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => now,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    // Concurrent approval of the same request: one wins, one fails
    const approveTime = new Date(now.getTime() + 2_000);
    const [firstResult, secondResult] = await Promise.allSettled([
      approveJoinRequest(
        host,
        { roomId: room.id, requestId: req1.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => approveTime,
        },
      ),
      approveJoinRequest(
        host,
        { roomId: room.id, requestId: req1.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => approveTime,
        },
      ),
    ]);

    const fulfilled = [firstResult, secondResult].filter(
      (r) => r.status === 'fulfilled',
    );
    const rejected = [firstResult, secondResult].filter(
      (r) => r.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      status: 'rejected',
      reason: { statusCode: 409, code: 'CONFLICT' },
    });

    const approved = (
      fulfilled[0] as PromiseFulfilledResult<
        Awaited<ReturnType<typeof approveJoinRequest>>
      >
    ).value;
    expect(approved.joinRequest.status).toBe('APPROVED');
    expect(approved.room.players).toHaveLength(2);
    expect(
      approved.room.players.find((p) => p.guestId === requester1.guestId),
    ).toMatchObject({
      guestId: requester1.guestId,
      username: requester1.username,
      isHost: false,
      isReady: false,
    });
    // Reactivated existing membership row
    const reactivated = prisma._memberships.get(
      `${room.id}:${requester1.guestId}`,
    );
    expect(reactivated?.id).toBe('mem_old');
    expect(reactivated?.leftAt).toBeNull();
    expect(reactivated?.isReady).toBe(false);

    // Approving second requester fails because room is now full
    await expect(
      approveJoinRequest(
        host,
        { roomId: room.id, requestId: req2.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => approveTime,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('prevents two simultaneous approvals of different requests from exceeding room capacity', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const requester1 = seedGuest(prisma, 'guest_2', 'PlayerTwo', 'pencil');
    const requester2 = seedGuest(prisma, 'guest_3', 'PlayerThree', 'crayon');
    const now = new Date('2026-01-01T00:00:00.000Z');

    const room = seedRoom(prisma, {
      id: 'room_1',
      code: 'ABC234',
      hostId: host.guestId,
      lastActivityAt: now,
    });

    const req1 = await requestJoinRoom(requester1, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      now: () => now,
    });
    const req2 = await requestJoinRoom(requester2, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      now: () => now,
    });

    // Yield inside findUnique so both transactions would overlap without the Room row lock
    const originalFindUnique = prisma.room.findUnique;
    prisma.room.findUnique = vi.fn(async (args) => {
      const result = await originalFindUnique(args);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return result;
    });

    const approveTime = new Date(now.getTime() + 1_000);
    const results = await Promise.allSettled([
      approveJoinRequest(
        host,
        { roomId: room.id, requestId: req1.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => approveTime,
        },
      ),
      approveJoinRequest(
        host,
        { roomId: room.id, requestId: req2.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => approveTime,
        },
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      status: 'rejected',
      reason: { statusCode: 409, code: 'CONFLICT' },
    });

    const activeMembers = Array.from(prisma._memberships.values()).filter(
      (m) => m.roomId === room.id && m.leftAt === null,
    );
    expect(activeMembers).toHaveLength(2);
  });

  it('expires the request on rollback if the 30-second TTL elapsed during a failed transaction', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const requester = seedGuest(prisma, 'guest_2', 'PlayerTwo', 'pencil');
    const baseMs = new Date('2026-01-01T00:00:00.000Z').getTime();
    let currentMs = baseMs;

    const room = seedRoom(prisma, {
      id: 'room_1',
      code: 'ABC234',
      hostId: host.guestId,
      lastActivityAt: new Date(baseMs),
    });

    const onExpire = vi.fn();
    const pending = store.createRequest(
      {
        roomId: room.id,
        roomCode: 'ABC234',
        requester,
        onExpire,
      },
      baseMs,
    );

    prisma.$transaction = vi.fn(async () => {
      // Simulate 35 seconds elapsing before the DB transaction fails
      currentMs = baseMs + JOIN_REQUEST_TTL_MS + 5_000;
      throw new Error('Transient DB error');
    });

    currentMs = baseMs + 2_000;
    await expect(
      approveJoinRequest(
        host,
        { roomId: room.id, requestId: pending.requestId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          joinRequestStore: store,
          now: () => new Date(currentMs),
        },
      ),
    ).rejects.toThrow('Transient DB error');

    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(store.getPendingCount()).toBe(0);
  });
});

describe('joinRequests HTTP routes', () => {
  let server: HttpServer | null = null;
  let store: JoinRequestStore;

  beforeEach(() => {
    store = new JoinRequestStore();
  });

  afterEach(async () => {
    store.clearAll();
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server?.close((err) => (err ? reject(err) : resolve()));
      });
      server = null;
    }
  });

  async function startTestServer(
    prisma: ReturnType<typeof createInMemoryPrisma>,
  ) {
    const app = createApp({
      isProduction: false,
      prisma: prisma as unknown as GuestPrismaClient &
        Partial<RoomsPrismaClient>,
      joinRequestStore: store,
    });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  async function createGuestCookie(
    baseUrl: string,
    username: string,
    avatar = 'brush',
  ) {
    const res = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, avatar }),
    });
    expect(res.status).toBe(201);
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toBeTruthy();
    const cookiePair = setCookie!.split(';')[0]!;
    const body = (await res.json()) as { guest: GuestIdentity };
    return { cookie: cookiePair, guest: body.guest };
  }

  it('requires guest auth for join, approve, and reject routes', async () => {
    const prisma = createInMemoryPrisma();
    const baseUrl = await startTestServer(prisma);

    const joinRes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'ABC234' }),
    });
    expect(joinRes.status).toBe(401);

    const approveRes = await fetch(
      `${baseUrl}/api/rooms/room_1/join-requests/req_1/approve`,
      { method: 'POST' },
    );
    expect(approveRes.status).toBe(401);

    const rejectRes = await fetch(
      `${baseUrl}/api/rooms/room_1/join-requests/req_1/reject`,
      { method: 'POST' },
    );
    expect(rejectRes.status).toBe(401);
  });

  it('completes join -> approve and join -> reject flows over HTTP', async () => {
    const prisma = createInMemoryPrisma();
    const baseUrl = await startTestServer(prisma);

    const host = await createGuestCookie(baseUrl, 'HostPlayer', 'brush');
    const guestA = await createGuestCookie(baseUrl, 'GuestAlpha', 'pencil');
    const guestB = await createGuestCookie(baseUrl, 'GuestBeta', 'crayon');

    // Host creates room
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: host.cookie,
      },
      body: JSON.stringify({}),
    });
    expect(createRes.status).toBe(201);
    const { room } = (await createRes.json()) as {
      room: { id: string; code: string };
    };

    // Invalid code -> 400
    const badJoinRes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: guestA.cookie,
      },
      body: JSON.stringify({ code: 'invalid' }),
    });
    expect(badJoinRes.status).toBe(400);

    // Guest A requests to join
    const joinARes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: guestA.cookie,
      },
      body: JSON.stringify({ code: room.code }),
    });
    expect(joinARes.status).toBe(201);
    const parsedJoinA = joinRequestResponseSchema.parse(await joinARes.json());

    // Host rejects Guest A
    const rejectARes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-requests/${parsedJoinA.joinRequest.requestId}/reject`,
      {
        method: 'POST',
        headers: { Cookie: host.cookie },
      },
    );
    expect(rejectARes.status).toBe(200);
    const parsedRejectA = rejectJoinRequestResponseSchema.parse(
      await rejectARes.json(),
    );
    expect(parsedRejectA.joinRequest.status).toBe('REJECTED');

    // Guest A is in 2-minute cooldown
    const retryARes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: guestA.cookie,
      },
      body: JSON.stringify({ code: room.code }),
    });
    expect(retryARes.status).toBe(429);

    // Guest B requests to join and Host approves
    const joinBRes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: guestB.cookie,
      },
      body: JSON.stringify({ code: room.code }),
    });
    expect(joinBRes.status).toBe(201);
    const parsedJoinB = joinRequestResponseSchema.parse(await joinBRes.json());

    // Non-host cannot approve
    const forbiddenApprove = await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-requests/${parsedJoinB.joinRequest.requestId}/approve`,
      {
        method: 'POST',
        headers: { Cookie: guestB.cookie },
      },
    );
    expect(forbiddenApprove.status).toBe(403);

    // Host approves
    const approveBRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-requests/${parsedJoinB.joinRequest.requestId}/approve`,
      {
        method: 'POST',
        headers: { Cookie: host.cookie },
      },
    );
    expect(approveBRes.status).toBe(200);
    const parsedApproveB = approveJoinRequestResponseSchema.parse(
      await approveBRes.json(),
    );
    expect(parsedApproveB.joinRequest.status).toBe('APPROVED');
    expect(parsedApproveB.room.players).toHaveLength(2);
  });
});
