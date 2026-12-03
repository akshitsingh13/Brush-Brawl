import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  currentRoomResponseSchema,
  kickPlayerResponseSchema,
  leaveRoomResponseSchema,
  roomResponseSchema,
  type ClientToServerEvents,
  type GuestIdentity,
  type RoomClosedPayload,
  type RoomKickedPayload,
  type RoomUpdatedPayload,
  type ServerToClientEvents,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type { GuestPrismaClient } from '../dist/modules/guest/guest.service.js';
import { JoinRequestStore } from '../dist/modules/rooms/joinRequests.store.js';
import {
  getCurrentRoom,
  kickPlayer,
  leaveRoom,
  regenerateRoomCode,
  requestJoinRoom,
  setRoomJoinOpen,
  updateRoomSettings,
  type RoomsPrismaClient,
} from '../dist/modules/rooms/rooms.service.js';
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

function createInMemoryPrisma() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships = new Map<string, StoredMembership>();
  const roomLocks = new Map<string, Promise<void>>();
  let nextGuestId = 1;
  let nextRoomId = 1;
  let nextMembershipId = 1;

  function buildMembershipsInclude(
    roomId: string,
    include?: {
      where?: { leftAt?: null };
      include?: { guest?: unknown };
    },
  ) {
    return Array.from(memberships.values())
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

        return {
          ...room,
          memberships: include?.memberships
            ? buildMembershipsInclude(room.id)
            : undefined,
        };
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
        data: {
          code?: string;
          hostId?: string;
          joinOpen?: boolean;
          difficulty?: string;
          rounds?: number;
          roundDurationSeconds?: number;
          closedAt?: Date | null;
          lastActivityAt?: Date;
        };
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
        if (data.code !== undefined) {
          for (const other of rooms.values()) {
            if (
              other.id !== room.id &&
              other.closedAt === null &&
              other.code === data.code
            ) {
              throw createRoomCodeP2002Error();
            }
          }
          room.code = data.code;
        }
        if (data.hostId !== undefined) {
          room.hostId = data.hostId;
        }
        if (data.joinOpen !== undefined) {
          room.joinOpen = data.joinOpen;
        }
        if (data.difficulty !== undefined) {
          room.difficulty = data.difficulty;
        }
        if (data.rounds !== undefined) {
          room.rounds = data.rounds;
        }
        if (data.roundDurationSeconds !== undefined) {
          room.roundDurationSeconds = data.roundDurationSeconds;
        }
        if (data.closedAt !== undefined) {
          room.closedAt = data.closedAt;
        }
        if (data.lastActivityAt !== undefined) {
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
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          guestId: string;
          leftAt?: null;
          room?: { closedAt?: null };
        };
      }) => {
        return Array.from(memberships.values())
          .filter((m) => m.guestId === where.guestId)
          .filter((m) => (where.leftAt === null ? m.leftAt === null : true))
          .filter((m) => {
            if (where.room?.closedAt === null) {
              const room = rooms.get(m.roomId);
              return room ? room.closedAt === null : false;
            }
            return true;
          })
          .map((m) => ({ roomId: m.roomId }));
      },
    ),
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { roomId_guestId: { roomId: string; guestId: string } };
      }) => {
        const key = `${where.roomId_guestId.roomId}:${where.roomId_guestId.guestId}`;
        const existing = memberships.get(key);
        return existing ? { ...existing } : null;
      },
    ),
    update: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { roomId_guestId: { roomId: string; guestId: string } };
        data: { leftAt?: Date | null; isReady?: boolean };
      }) => {
        const key = `${where.roomId_guestId.roomId}:${where.roomId_guestId.guestId}`;
        const existing = memberships.get(key);
        if (!existing) {
          throw new Error(`Membership ${key} not found`);
        }
        if (data.leftAt !== undefined) {
          existing.leftAt = data.leftAt;
        }
        if (data.isReady !== undefined) {
          existing.isReady = data.isReady;
        }
        return { ...existing };
      },
    ),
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

  return {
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
    _guests: guests,
    _rooms: rooms,
    _memberships: memberships,
  };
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

function seedRoomWithMembers(
  prisma: ReturnType<typeof createInMemoryPrisma>,
  options: {
    id: string;
    code: string;
    host: GuestIdentity;
    hostReady?: boolean;
    guest?: GuestIdentity;
    guestReady?: boolean;
    status?: string;
    joinOpen?: boolean;
  },
): StoredRoom {
  const now = new Date();
  const room: StoredRoom = {
    id: options.id,
    code: options.code,
    hostId: options.host.guestId,
    status: options.status ?? 'LOBBY',
    joinOpen: options.joinOpen ?? true,
    difficulty: 'medium',
    rounds: 3,
    roundDurationSeconds: 60,
    lastActivityAt: now,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  prisma._rooms.set(room.id, room);
  prisma._memberships.set(`${room.id}:${options.host.guestId}`, {
    id: `mem_${room.id}_${options.host.guestId}`,
    roomId: room.id,
    guestId: options.host.guestId,
    isReady: options.hostReady ?? false,
    joinedAt: now,
    leftAt: null,
  });
  if (options.guest) {
    prisma._memberships.set(`${room.id}:${options.guest.guestId}`, {
      id: `mem_${room.id}_${options.guest.guestId}`,
      roomId: room.id,
      guestId: options.guest.guestId,
      isReady: options.guestReady ?? false,
      joinedAt: new Date(now.getTime() + 1_000),
      leftAt: null,
    });
  }
  return room;
}

describe('M1.5a room & host mutations service', () => {
  let store: JoinRequestStore;

  beforeEach(() => {
    store = new JoinRequestStore();
  });

  afterEach(() => {
    store.clearAll();
  });

  it('supports normal leave, idempotent duplicate leave, and rejects non-members', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const outsider = seedGuest(prisma, 'guest_3', 'Outsider');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest,
      guestReady: true,
    });

    await expect(
      leaveRoom(outsider, room.id, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    const first = await leaveRoom(guest, room.id, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });
    expect(first.closed).toBe(false);
    expect(first.room?.players).toHaveLength(1);
    expect(first.room?.hostId).toBe(host.guestId);
    const leftMembership = prisma._memberships.get(
      `${room.id}:${guest.guestId}`,
    );
    expect(leftMembership?.leftAt).not.toBeNull();
    expect(leftMembership?.isReady).toBe(false);

    // Duplicate leave is idempotent
    const second = await leaveRoom(guest, room.id, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });
    expect(second.closed).toBe(false);
    expect(second.room?.players).toHaveLength(1);
  });

  it('transfers host ownership when host leaves with one member remaining', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest,
    });

    const result = await leaveRoom(host, room.id, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });

    expect(result.closed).toBe(false);
    expect(result.room?.hostId).toBe(guest.guestId);
    expect(result.room?.players).toEqual([
      expect.objectContaining({
        guestId: guest.guestId,
        isHost: true,
      }),
    ]);
  });

  it('closes the room, invalidates its code, and cancels pending join requests when last member leaves', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const requester = seedGuest(prisma, 'guest_2', 'Requester');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
    });

    await requestJoinRoom(requester, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });
    expect(store.getPendingCount()).toBe(1);

    const closed = await leaveRoom(host, room.id, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });
    expect(closed).toEqual({
      roomId: room.id,
      closed: true,
      room: null,
    });
    expect(prisma._rooms.get(room.id)?.closedAt).not.toBeNull();
    expect(store.getPendingCount()).toBe(0);

    // Old code is invalidated
    await expect(
      requestJoinRoom(requester, room.code, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    // Duplicate leave after room closed is idempotent
    const repeat = await leaveRoom(host, room.id, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });
    expect(repeat).toEqual({
      roomId: room.id,
      closed: true,
      room: null,
    });
  });

  it('kicks a player in LOBBY, resets remaining readiness only when kicked player was ready, and imposes no cooldown', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      hostReady: true,
      guest,
      guestReady: false,
    });

    // Non-host cannot kick
    await expect(
      kickPlayer(guest, room.id, host.guestId, {
        prisma: prisma as unknown as RoomsPrismaClient,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // Host cannot kick self
    await expect(
      kickPlayer(host, room.id, host.guestId, {
        prisma: prisma as unknown as RoomsPrismaClient,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

    // Kick unready guest -> host remains ready
    const kickUnready = await kickPlayer(host, room.id, guest.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
    });
    expect(kickUnready.kickedGuestId).toBe(guest.guestId);
    expect(kickUnready.room.players).toHaveLength(1);
    expect(kickUnready.room.players[0]?.isReady).toBe(true);

    // No kick cooldown: guest can immediately request to join again
    const rejoinReq = await requestJoinRoom(guest, room.code, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });
    expect(rejoinReq.status).toBe('PENDING');

    // Re-add guest as ready and kick -> host readiness resets
    prisma._memberships.set(`${room.id}:${guest.guestId}`, {
      id: 'mem_2',
      roomId: room.id,
      guestId: guest.guestId,
      isReady: true,
      joinedAt: new Date(),
      leftAt: null,
    });

    const kickReady = await kickPlayer(host, room.id, guest.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
    });
    expect(kickReady.room.players[0]?.isReady).toBe(false);

    // Kick rejected outside LOBBY
    prisma._rooms.get(room.id)!.status = 'ROUND_ACTIVE';
    await expect(
      kickPlayer(host, room.id, guest.guestId, {
        prisma: prisma as unknown as RoomsPrismaClient,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('regenerates room code with P2002 retry, invalidates old code, preserves memberships, and cancels pending requests', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const member = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const requester = seedGuest(prisma, 'guest_3', 'Waiter');

    seedRoomWithMembers(prisma, {
      id: 'room_taken',
      code: 'TAKEN2',
      host: requester,
    });
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest: member,
    });

    // Non-host rejected
    await expect(
      regenerateRoomCode(member, room.id, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // Create a pending request on another room? No, remove member temporarily to create pending on room_1
    prisma._memberships.get(`${room.id}:${member.guestId}`)!.leftAt =
      new Date();
    const pending = await requestJoinRoom(requester, 'ABC234', {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });
    expect(store.getPendingCount()).toBe(1);
    prisma._memberships.get(`${room.id}:${member.guestId}`)!.leftAt = null;

    // Regenerate code: first generated code collides with TAKEN2, second succeeds
    const generateCode = vi
      .fn<() => string>()
      .mockReturnValueOnce('TAKEN2')
      .mockReturnValueOnce('NEW567');

    const updated = await regenerateRoomCode(host, room.id, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
      generateCode,
    });

    expect(generateCode).toHaveBeenCalledTimes(2);
    expect(updated.code).toBe('NEW567');
    expect(updated.players).toHaveLength(2);
    expect(store.getPendingCount()).toBe(0);
    expect(store.getPendingRequest(pending.requestId)).toBeNull();

    // Old code is invalid; new code works (when room has space)
    prisma._memberships.get(`${room.id}:${member.guestId}`)!.leftAt =
      new Date();
    await expect(
      requestJoinRoom(requester, 'ABC234', {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    const newReq = await requestJoinRoom(requester, 'NEW567', {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: store,
    });
    expect(newReq.roomCode).toBe('NEW567');

    // Rejected outside LOBBY
    prisma._rooms.get(room.id)!.status = 'COUNTDOWN';
    await expect(
      regenerateRoomCode(host, room.id, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: store,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('toggles joinOpen in LOBBY and rejects non-host or non-LOBBY requests', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const member = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest: member,
    });

    await expect(
      setRoomJoinOpen(member, room.id, false, {
        prisma: prisma as unknown as RoomsPrismaClient,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    const closedJoin = await setRoomJoinOpen(host, room.id, false, {
      prisma: prisma as unknown as RoomsPrismaClient,
    });
    expect(closedJoin.joinOpen).toBe(false);

    const reopenedJoin = await setRoomJoinOpen(host, room.id, true, {
      prisma: prisma as unknown as RoomsPrismaClient,
    });
    expect(reopenedJoin.joinOpen).toBe(true);

    prisma._rooms.get(room.id)!.status = 'ROUND_ACTIVE';
    await expect(
      setRoomJoinOpen(host, room.id, false, {
        prisma: prisma as unknown as RoomsPrismaClient,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('returns current room or null for no room, left membership, and closed room', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');

    expect(
      await getCurrentRoom(guest, {
        prisma: prisma as unknown as RoomsPrismaClient,
      }),
    ).toBeNull();

    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest,
    });

    const active = await getCurrentRoom(guest, {
      prisma: prisma as unknown as RoomsPrismaClient,
    });
    expect(active?.id).toBe(room.id);
    expect(active?.players).toHaveLength(2);

    // Left membership -> null
    prisma._memberships.get(`${room.id}:${guest.guestId}`)!.leftAt = new Date();
    expect(
      await getCurrentRoom(guest, {
        prisma: prisma as unknown as RoomsPrismaClient,
      }),
    ).toBeNull();

    // Closed room -> null for host too
    prisma._rooms.get(room.id)!.closedAt = new Date();
    expect(
      await getCurrentRoom(host, {
        prisma: prisma as unknown as RoomsPrismaClient,
      }),
    ).toBeNull();
  });

  it('updates room settings in LOBBY, resets readiness when both ready, updates lastActivityAt, and rejects non-host/non-LOBBY', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const initialTime = new Date('2026-01-01T00:00:00.000Z');
    const laterTime = new Date('2026-01-01T00:05:00.000Z');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      hostReady: true,
      guest,
      guestReady: true,
    });
    room.lastActivityAt = initialTime;

    // Non-host rejected
    await expect(
      updateRoomSettings(
        guest,
        room.id,
        { difficulty: 'hard', rounds: 5, roundDurationSeconds: 120 },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          now: () => laterTime,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // Invalid settings rejected
    await expect(
      updateRoomSettings(
        host,
        room.id,
        {
          difficulty: 'hard',
          rounds: 5,
          roundDurationSeconds: 10,
        },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          now: () => laterTime,
        },
      ),
    ).rejects.toThrow();

    // Valid update resets both ready states and updates lastActivityAt
    const updated = await updateRoomSettings(
      host,
      room.id,
      { difficulty: 'hard', rounds: 5, roundDurationSeconds: 120 },
      { prisma: prisma as unknown as RoomsPrismaClient, now: () => laterTime },
    );
    expect(updated.settings).toEqual({
      difficulty: 'hard',
      rounds: 5,
      roundDurationSeconds: 120,
    });
    expect(updated.players.every((p) => !p.isReady)).toBe(true);
    expect(prisma._rooms.get(room.id)?.lastActivityAt).toEqual(laterTime);

    // Non-LOBBY rejected
    prisma._rooms.get(room.id)!.status = 'ROUND_ACTIVE';
    await expect(
      updateRoomSettings(
        host,
        room.id,
        { difficulty: 'easy', rounds: 3, roundDurationSeconds: 60 },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          now: () => laterTime,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });
});

type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function waitForEvent<T>(socket: TypedClientSocket, event: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event: ${event}`));
    }, 3000);
    socket.once(
      event as keyof ServerToClientEvents,
      ((payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      }) as never,
    );
  });
}

describe('M1.5a HTTP and Socket.IO integration', () => {
  let httpServer: HttpServer | null = null;
  let io: TypedSocketServer | null = null;
  let store: JoinRequestStore;
  const openSockets: TypedClientSocket[] = [];

  beforeEach(() => {
    store = new JoinRequestStore();
  });

  afterEach(async () => {
    for (const socket of openSockets) {
      socket.disconnect();
    }
    openSockets.length = 0;
    store.clearAll();

    if (io) {
      await new Promise<void>((resolve) => {
        io?.close(() => resolve());
      });
      io = null;
    }
    if (httpServer) {
      await new Promise<void>((resolve) => {
        httpServer?.close(() => resolve());
      });
      httpServer = null;
    }
  });

  async function startServer() {
    const prisma = createInMemoryPrisma();
    const ioRef: { current?: TypedSocketServer } = {};
    const app = createApp({
      isProduction: false,
      prisma: prisma as unknown as GuestPrismaClient &
        Partial<RoomsPrismaClient>,
      joinRequestStore: store,
      getSocketServer: () => ioRef.current,
    });
    httpServer = createServer(app);
    const socketServer = createSocketServer(httpServer, {
      prisma: prisma as unknown as GuestPrismaClient,
      joinRequestStore: store,
    });
    ioRef.current = socketServer;
    io = socketServer;

    await new Promise<void>((resolve) => {
      httpServer?.listen(0, '127.0.0.1', () => resolve());
    });
    const address = httpServer.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${address.port}`, prisma };
  }

  async function createGuestSession(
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
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const { guest } = (await res.json()) as { guest: GuestIdentity };
    return { cookie, guest };
  }

  async function connectClient(
    baseUrl: string,
    cookie: string,
  ): Promise<TypedClientSocket> {
    const socket = connectSocketClient(baseUrl, {
      extraHeaders: { cookie },
      transports: ['websocket'],
      autoConnect: true,
    }) as TypedClientSocket;
    openSockets.push(socket);

    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', (err) => reject(err));
    });
    return socket;
  }

  it('rejects unauthenticated M1.5a HTTP requests', async () => {
    const { baseUrl } = await startServer();

    for (const [path, body] of [
      ['/api/rooms/room_1/leave', undefined],
      ['/api/rooms/room_1/kick', { guestId: 'guest_2' }],
      ['/api/rooms/room_1/regenerate-code', undefined],
      ['/api/rooms/room_1/join-open', { joinOpen: false }],
    ] as const) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      expect(res.status).toBe(401);
    }
  });

  it('emits Socket.IO updates and cleans up room-channel membership on kick and leave', async () => {
    const { baseUrl } = await startServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const guest = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');

    const hostSocket = await connectClient(baseUrl, host.cookie);
    const guestSocket = await connectClient(baseUrl, guest.cookie);

    // Host creates room
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({}),
    });
    expect(createRes.status).toBe(201);
    const { room } = roomResponseSchema.parse(await createRes.json());

    // Guest joins & host approves
    const joinRes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guest.cookie },
      body: JSON.stringify({ code: room.code }),
    });
    const { joinRequest } = (await joinRes.json()) as {
      joinRequest: { requestId: string };
    };

    const approvedPromise = waitForEvent(
      guestSocket,
      SOCKET_EVENTS.ROOM_JOIN_APPROVED,
    );
    await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-requests/${joinRequest.requestId}/approve`,
      { method: 'POST', headers: { Cookie: host.cookie } },
    );
    await approvedPromise;

    // Host toggles joinOpen -> both receive room:updated
    const hostUpdated1 = waitForEvent<RoomUpdatedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
    );
    const guestUpdated1 = waitForEvent<RoomUpdatedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
    );
    const joinOpenRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-open`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
        body: JSON.stringify({ joinOpen: false }),
      },
    );
    expect(joinOpenRes.status).toBe(200);
    expect((await hostUpdated1).room.joinOpen).toBe(false);
    expect((await guestUpdated1).room.joinOpen).toBe(false);

    // GET /api/rooms/current returns active room for guest
    const currentRes = await fetch(`${baseUrl}/api/rooms/current`, {
      headers: { Cookie: guest.cookie },
    });
    expect(currentRes.status).toBe(200);
    expect(
      currentRoomResponseSchema.parse(await currentRes.json()).room?.id,
    ).toBe(room.id);

    // PATCH /api/rooms/:roomId/settings updates settings and emits room:updated
    const guestSettingsUpdated = waitForEvent<RoomUpdatedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
    );
    const settingsRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/settings`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
        body: JSON.stringify({
          settings: {
            difficulty: 'hard',
            rounds: 5,
            roundDurationSeconds: 120,
          },
        }),
      },
    );
    expect(settingsRes.status).toBe(200);
    expect((await guestSettingsUpdated).room.settings).toEqual({
      difficulty: 'hard',
      rounds: 5,
      roundDurationSeconds: 120,
    });

    // Host kicks guest -> guest receives room:kicked and is removed from room channel
    const kickedPromise = waitForEvent<RoomKickedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_KICKED,
    );
    const hostUpdated2 = waitForEvent<RoomUpdatedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
    );
    const kickRes = await fetch(`${baseUrl}/api/rooms/${room.id}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({ guestId: guest.guest.guestId }),
    });
    expect(kickRes.status).toBe(200);
    const parsedKick = kickPlayerResponseSchema.parse(await kickRes.json());
    expect(parsedKick.kickedGuestId).toBe(guest.guest.guestId);
    expect((await kickedPromise).roomId).toBe(room.id);
    expect((await hostUpdated2).room.players).toHaveLength(1);

    // Kicked guest no longer receives room:updated when host regenerates code
    let guestReceivedAfterKick = 0;
    guestSocket.on(SOCKET_EVENTS.ROOM_UPDATED, () => {
      guestReceivedAfterKick++;
    });
    const hostUpdated3 = waitForEvent<RoomUpdatedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
    );
    const regenRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/regenerate-code`,
      { method: 'POST', headers: { Cookie: host.cookie } },
    );
    expect(regenRes.status).toBe(200);
    const regenRoom = roomResponseSchema.parse(await regenRes.json()).room;
    expect(regenRoom.code).not.toBe(room.code);
    expect((await hostUpdated3).room.code).toBe(regenRoom.code);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(guestReceivedAfterKick).toBe(0);

    // Last member leaves -> room:closed emitted to host
    const closedPromise = waitForEvent<RoomClosedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_CLOSED,
    );
    const leaveRes = await fetch(`${baseUrl}/api/rooms/${room.id}/leave`, {
      method: 'POST',
      headers: { Cookie: host.cookie },
    });
    expect(leaveRes.status).toBe(200);
    const parsedLeave = leaveRoomResponseSchema.parse(await leaveRes.json());
    expect(parsedLeave.closed).toBe(true);
    expect(await closedPromise).toEqual({
      roomId: room.id,
      reason: 'empty',
    });
  });
});
