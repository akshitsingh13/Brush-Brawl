import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type ClientToServerEvents,
  type GuestIdentity,
  type RoomClosedPayload,
  type RoomHostTransferCancelledPayload,
  type RoomUpdatedPayload,
  type ServerToClientEvents,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type { GuestPrismaClient } from '../dist/modules/guest/guest.service.js';
import { HostTransferStore } from '../dist/modules/rooms/hostTransfer.store.js';
import {
  JoinRequestStore,
  LOBBY_INACTIVITY_TTL_MS,
} from '../dist/modules/rooms/joinRequests.store.js';
import {
  DISCONNECT_GRACE_TTL_MS,
  RoomLifecycleManager,
  type RoomLifecyclePrismaClient,
} from '../dist/modules/rooms/roomLifecycle.manager.js';
import {
  requestHostTransfer,
  setRoomJoinOpen,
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
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          closedAt?: null;
          status?: string;
          lastActivityAt?: { lte: Date };
        };
      }) => {
        return Array.from(rooms.values())
          .filter((r) => (where.closedAt === null ? r.closedAt === null : true))
          .filter((r) => (where.status ? r.status === where.status : true))
          .filter((r) =>
            where.lastActivityAt?.lte
              ? r.lastActivityAt.getTime() <= where.lastActivityAt.lte.getTime()
              : true,
          )
          .map((r) => ({ id: r.id }));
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
          hostId?: string;
          joinOpen?: boolean;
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
        if (data.hostId !== undefined) {
          room.hostId = data.hostId;
        }
        if (data.joinOpen !== undefined) {
          room.joinOpen = data.joinOpen;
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
          room?: { closedAt?: null; status?: string };
        };
      }) => {
        return Array.from(memberships.values())
          .filter((m) => m.guestId === where.guestId)
          .filter((m) => (where.leftAt === null ? m.leftAt === null : true))
          .filter((m) => {
            const room = rooms.get(m.roomId);
            if (!room) {
              return false;
            }
            if (where.room?.closedAt === null && room.closedAt !== null) {
              return false;
            }
            if (where.room?.status && room.status !== where.room.status) {
              return false;
            }
            return true;
          })
          .map((m) => {
            const room = rooms.get(m.roomId);
            return {
              roomId: m.roomId,
              room: room ? { status: room.status } : undefined,
            };
          });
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
    lastActivityAt?: Date;
  },
): StoredRoom {
  const now = options.lastActivityAt ?? new Date();
  const room: StoredRoom = {
    id: options.id,
    code: options.code,
    hostId: options.host.guestId,
    status: options.status ?? 'LOBBY',
    joinOpen: true,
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

describe('M1.5c RoomLifecycleManager unit & concurrency tests', () => {
  let lifecycle: RoomLifecycleManager;
  let joinStore: JoinRequestStore;
  let transferStore: HostTransferStore;

  beforeEach(() => {
    vi.useFakeTimers();
    lifecycle = new RoomLifecycleManager();
    joinStore = new JoinRequestStore();
    transferStore = new HostTransferStore();
  });

  afterEach(() => {
    lifecycle.clearAll();
    joinStore.clearAll();
    transferStore.clearAll();
    vi.useRealTimers();
  });

  it('starts exactly one grace period on last socket disconnect and ignores partial tab disconnects', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest,
    });

    const joinedChannels: string[] = [];
    await lifecycle.handleSocketConnected(
      guest.guestId,
      'sock_a',
      (ch) => {
        joinedChannels.push(ch);
      },
      { prisma: prisma as unknown as RoomLifecyclePrismaClient },
    );
    await lifecycle.handleSocketConnected(
      guest.guestId,
      'sock_b',
      (ch) => {
        joinedChannels.push(ch);
      },
      { prisma: prisma as unknown as RoomLifecyclePrismaClient },
    );
    expect(joinedChannels).toEqual(['room:room_1', 'room:room_1']);

    // Disconnecting first of two sockets does NOT mark disconnected or start grace
    const firstDisc = await lifecycle.handleSocketDisconnected(
      guest.guestId,
      'sock_a',
      {
        prisma: prisma as unknown as RoomLifecyclePrismaClient,
        joinRequestStore: joinStore,
        hostTransferStore: transferStore,
      },
    );
    expect(firstDisc.isLastSocket).toBe(false);
    expect(lifecycle.getConnectionStatus(guest.guestId)).toBe('connected');
    expect(lifecycle.getGraceCount()).toBe(0);

    // Disconnecting last socket starts exactly one grace period
    const lastDisc = await lifecycle.handleSocketDisconnected(
      guest.guestId,
      'sock_b',
      {
        prisma: prisma as unknown as RoomLifecyclePrismaClient,
        joinRequestStore: joinStore,
        hostTransferStore: transferStore,
      },
    );
    expect(lastDisc.isLastSocket).toBe(true);
    expect(lifecycle.getConnectionStatus(guest.guestId)).toBe('disconnected');
    expect(lifecycle.getGraceCount()).toBe(1);
    expect(
      prisma._memberships.get(`${room.id}:${guest.guestId}`)?.leftAt,
    ).toBeNull();
  });

  it('cancels grace expiry on reconnect within 30s and prevents restoring membership after expiry', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest,
      guestReady: true,
    });

    await lifecycle.handleSocketConnected(guest.guestId, 'sock_1', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });
    await lifecycle.handleSocketDisconnected(guest.guestId, 'sock_1', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });

    // Reconnect at 15s -> cancels expiry, keeps membership
    await vi.advanceTimersByTimeAsync(15_000);
    const channels1: string[] = [];
    await lifecycle.handleSocketConnected(
      guest.guestId,
      'sock_2',
      (ch) => {
        channels1.push(ch);
      },
      { prisma: prisma as unknown as RoomLifecyclePrismaClient },
    );
    expect(channels1).toEqual([`room:${room.id}`]);
    expect(lifecycle.getGraceCount()).toBe(0);
    expect(lifecycle.getConnectionStatus(guest.guestId)).toBe('connected');

    // Advance another 30s while connected -> membership stays intact
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_TTL_MS + 1_000);
    expect(
      prisma._memberships.get(`${room.id}:${guest.guestId}`)?.leftAt,
    ).toBeNull();

    // Disconnect again and let 30s expire -> slot released, reconnect does NOT restore room channel
    await lifecycle.handleSocketDisconnected(guest.guestId, 'sock_2', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_TTL_MS + 50);

    const expiredMembership = prisma._memberships.get(
      `${room.id}:${guest.guestId}`,
    );
    expect(expiredMembership?.leftAt).not.toBeNull();
    expect(expiredMembership?.isReady).toBe(false);
    expect(lifecycle.getGraceCount()).toBe(0);

    const channelsAfterExpiry: string[] = [];
    await lifecycle.handleSocketConnected(
      guest.guestId,
      'sock_3',
      (ch) => {
        channelsAfterExpiry.push(ch);
      },
      { prisma: prisma as unknown as RoomLifecyclePrismaClient },
    );
    expect(channelsAfterExpiry).toEqual([]);
  });

  it('performs temporary host transfer on host disconnect, restores on reconnect, and never overwrites a newer legitimate host', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest,
    });

    await lifecycle.handleSocketConnected(host.guestId, 'sock_h1', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });
    await lifecycle.handleSocketConnected(guest.guestId, 'sock_g1', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });

    // Host disconnects -> temporary transfer to guest
    await lifecycle.handleSocketDisconnected(host.guestId, 'sock_h1', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });
    expect(prisma._rooms.get(room.id)?.hostId).toBe(guest.guestId);
    expect(lifecycle.getTempHostAssignment(room.id)).toEqual({
      originalHostId: host.guestId,
      tempHostId: guest.guestId,
    });

    // Host reconnects within 30s -> ownership restored
    await vi.advanceTimersByTimeAsync(10_000);
    await lifecycle.handleSocketConnected(host.guestId, 'sock_h2', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });
    expect(prisma._rooms.get(room.id)?.hostId).toBe(host.guestId);
    expect(lifecycle.getTempHostAssignment(room.id)).toBeNull();

    // Host disconnects again -> temp transfer to guest, then hostId legitimately changes via another assignment
    await lifecycle.handleSocketDisconnected(host.guestId, 'sock_h2', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });
    expect(prisma._rooms.get(room.id)?.hostId).toBe(guest.guestId);

    // Simulate a newer legitimate host assignment (e.g., guest_3 replaced guest_2 and became host)
    const thirdPlayer = seedGuest(prisma, 'guest_3', 'PlayerThree');
    prisma._memberships.delete(`${room.id}:${guest.guestId}`);
    prisma._memberships.set(`${room.id}:${thirdPlayer.guestId}`, {
      id: 'mem_3',
      roomId: room.id,
      guestId: thirdPlayer.guestId,
      isReady: false,
      joinedAt: new Date(),
      leftAt: null,
    });
    prisma._rooms.get(room.id)!.hostId = thirdPlayer.guestId;

    await lifecycle.handleSocketConnected(host.guestId, 'sock_h3', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });
    // Must NOT overwrite newer legitimate host assignment
    expect(prisma._rooms.get(room.id)?.hostId).toBe('guest_3');
  });

  it('makes temporary host transfer permanent when host grace expires, and closes room only after both players grace expire', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest,
    });

    await lifecycle.handleSocketConnected(host.guestId, 'sock_h1', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });
    await lifecycle.handleSocketConnected(guest.guestId, 'sock_g1', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });

    // Case 1: Host disconnects and expires -> guest permanently becomes host
    await lifecycle.handleSocketDisconnected(host.guestId, 'sock_h1', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_TTL_MS + 50);

    expect(prisma._rooms.get(room.id)?.closedAt).toBeNull();
    expect(prisma._rooms.get(room.id)?.hostId).toBe(guest.guestId);
    expect(
      prisma._memberships.get(`${room.id}:${host.guestId}`)?.leftAt,
    ).not.toBeNull();

    // Re-add host for Case 2: Both players disconnect 10s apart
    prisma._memberships.set(`${room.id}:${host.guestId}`, {
      id: 'mem_rejoin',
      roomId: room.id,
      guestId: host.guestId,
      isReady: false,
      joinedAt: new Date(),
      leftAt: null,
    });
    await lifecycle.handleSocketConnected(host.guestId, 'sock_h2', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });

    // Guest (current host) disconnects at t=0
    await lifecycle.handleSocketDisconnected(guest.guestId, 'sock_g1', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });
    expect(prisma._rooms.get(room.id)?.hostId).toBe(host.guestId);

    // Host also disconnects at t=10s
    await vi.advanceTimersByTimeAsync(10_000);
    await lifecycle.handleSocketDisconnected(host.guestId, 'sock_h2', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });
    expect(lifecycle.getGraceCount()).toBe(2);

    // At t=30s (guest expires), room stays open because host still has 10s of grace left
    await vi.advanceTimersByTimeAsync(20_050);
    expect(prisma._rooms.get(room.id)?.closedAt).toBeNull();
    expect(lifecycle.getGraceCount()).toBe(1);

    // At t=40s (host expires), room closes
    await vi.advanceTimersByTimeAsync(10_000);
    expect(prisma._rooms.get(room.id)?.closedAt).not.toBeNull();
    expect(lifecycle.getGraceCount()).toBe(0);
  });

  it('handles concurrent reconnect vs grace expiry without releasing reconnected player', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest,
    });

    await lifecycle.handleSocketConnected(guest.guestId, 'sock_1', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });
    await lifecycle.handleSocketDisconnected(guest.guestId, 'sock_1', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });

    // Simulate reconnect racing right before grace expiry fires
    await lifecycle.handleSocketConnected(guest.guestId, 'sock_2', () => {}, {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
    });
    await lifecycle.expireGracePeriod(room.id, guest.guestId, 'stale_token', {
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
    });

    expect(
      prisma._memberships.get(`${room.id}:${guest.guestId}`)?.leftAt,
    ).toBeNull();
  });

  it('closes inactive lobbies after 15 minutes, discovers expired rooms after restart, cleans up pending state, and respects concurrent activity', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const waiter = seedGuest(prisma, 'guest_3', 'Waiter');
    const baseMs = new Date('2026-01-01T00:00:00.000Z').getTime();
    let nowMs = baseMs;

    // Room 1: stale (16m old) in LOBBY with a pending host transfer
    const staleRoom = seedRoomWithMembers(prisma, {
      id: 'room_stale',
      code: 'STL234',
      host,
      guest,
      lastActivityAt: new Date(baseMs - LOBBY_INACTIVITY_TTL_MS - 60_000),
    });
    await requestHostTransfer(host, staleRoom.id, guest.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
      hostTransferStore: transferStore,
      now: () => new Date(baseMs),
    });

    // Room 2: stale timestamp in LOBBY with a pending join request
    const staleWithJoinReq = seedRoomWithMembers(prisma, {
      id: 'room_join_stale',
      code: 'JRS234',
      host,
      lastActivityAt: new Date(baseMs - LOBBY_INACTIVITY_TTL_MS - 60_000),
    });
    joinStore.createRequest(
      {
        roomId: staleWithJoinReq.id,
        roomCode: 'JRS234',
        requester: waiter,
      },
      baseMs,
    );

    // Room 3: active match (ROUND_ACTIVE) with old timestamp -> must NOT be closed
    const activeMatchRoom = seedRoomWithMembers(prisma, {
      id: 'room_match',
      code: 'MTC234',
      host,
      guest,
      status: 'ROUND_ACTIVE',
      lastActivityAt: new Date(baseMs - LOBBY_INACTIVITY_TTL_MS - 60_000),
    });

    // Room 4: becomes active concurrently while sweep is inspecting -> must NOT be closed
    const refreshedRoom = seedRoomWithMembers(prisma, {
      id: 'room_refreshed',
      code: 'REF234',
      host,
      guest,
      lastActivityAt: new Date(baseMs - LOBBY_INACTIVITY_TTL_MS - 1_000),
    });

    let simulatedRefresh = false;
    const originalFindUnique = prisma.room.findUnique;
    prisma.room.findUnique = vi.fn(async (args) => {
      if (!simulatedRefresh && args.where.id === refreshedRoom.id) {
        simulatedRefresh = true;
        // Concurrent lobby activity updates lastActivityAt before/around lock check
        prisma._rooms.get(refreshedRoom.id)!.lastActivityAt = new Date(nowMs);
      }
      return originalFindUnique(args);
    });

    // Simulate server restart: a brand new RoomLifecycleManager runs startInactivitySweep
    const restartedLifecycle = new RoomLifecycleManager();
    restartedLifecycle.startInactivitySweep(
      {
        prisma: prisma as unknown as RoomLifecyclePrismaClient,
        joinRequestStore: joinStore,
        hostTransferStore: transferStore,
        now: () => new Date(nowMs),
      },
      60_000,
    );
    await vi.advanceTimersByTimeAsync(10);

    expect(prisma._rooms.get(staleRoom.id)?.closedAt).not.toBeNull();
    expect(prisma._rooms.get(staleWithJoinReq.id)?.closedAt).not.toBeNull();
    expect(prisma._rooms.get(activeMatchRoom.id)?.closedAt).toBeNull();
    expect(prisma._rooms.get(refreshedRoom.id)?.closedAt).toBeNull();
    expect(transferStore.getPendingCount()).toBe(0);
    expect(joinStore.getPendingCount()).toBe(0);

    // Now test Room 4 closing 15 minutes later when no new activity occurs
    await setRoomJoinOpen(host, refreshedRoom.id, false, {
      prisma: prisma as unknown as RoomsPrismaClient,
      lifecycleManager: restartedLifecycle,
      now: () => new Date(nowMs),
    });
    nowMs += LOBBY_INACTIVITY_TTL_MS + 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(prisma._rooms.get(refreshedRoom.id)?.closedAt).not.toBeNull();

    restartedLifecycle.clearAll();
  });
});

type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function waitForEvent<T>(
  socket: TypedClientSocket,
  event: string,
  timeoutMs = 3000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            reject(new Error(`Timed out waiting for socket event: ${event}`));
          }, timeoutMs)
        : null;
    socket.once(
      event as keyof ServerToClientEvents,
      ((payload: T) => {
        if (timer) {
          clearTimeout(timer);
        }
        resolve(payload);
      }) as never,
    );
  });
}

describe('M1.5c Socket.IO lifecycle integration', () => {
  let httpServer: HttpServer | null = null;
  let io: TypedSocketServer | null = null;
  let joinStore: JoinRequestStore;
  let transferStore: HostTransferStore;
  let lifecycle: RoomLifecycleManager;
  const openSockets: TypedClientSocket[] = [];

  beforeEach(() => {
    joinStore = new JoinRequestStore();
    transferStore = new HostTransferStore();
    lifecycle = new RoomLifecycleManager();
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const socket of openSockets) {
      socket.disconnect();
    }
    openSockets.length = 0;

    lifecycle.clearAll();
    joinStore.clearAll();
    transferStore.clearAll();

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
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
      lifecycleManager: lifecycle,
      getSocketServer: () => ioRef.current,
    });
    httpServer = createServer(app);
    const socketServer = createSocketServer(httpServer, {
      prisma: prisma as unknown as GuestPrismaClient &
        Partial<RoomLifecyclePrismaClient>,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
      lifecycleManager: lifecycle,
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

  it('emits temporary host transfer, restore on reconnect, and permanent transfer + channel removal on grace expiry', async () => {
    const { baseUrl } = await startServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const guest = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');

    const hostSocket1 = await connectClient(baseUrl, host.cookie);
    const guestSocket = await connectClient(baseUrl, guest.cookie);

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({}),
    });
    const { room } = (await createRes.json()) as {
      room: { id: string; code: string };
    };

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

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    // Host disconnects -> guest sees temp transfer & host disconnected
    const tempTransferEvent = waitForEvent<RoomUpdatedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
      0,
    );
    hostSocket1.disconnect();
    const tempState = await tempTransferEvent;
    expect(tempState.room.hostId).toBe(guest.guest.guestId);
    expect(
      tempState.room.players.find((p) => p.guestId === host.guest.guestId)
        ?.connectionStatus,
    ).toBe('disconnected');

    // Host reconnects within 30s -> host restored & connected
    const restoreEvent = waitForEvent<RoomUpdatedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
      0,
    );
    vi.useRealTimers();
    const hostSocket2 = await connectClient(baseUrl, host.cookie);
    const restoredState = await restoreEvent;
    expect(restoredState.room.hostId).toBe(host.guest.guestId);
    expect(
      restoredState.room.players.find((p) => p.guestId === host.guest.guestId)
        ?.connectionStatus,
    ).toBe('connected');

    // Guest disconnects and expires -> guest slot released, host receives room:updated
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const guestDiscEvent = waitForEvent<RoomUpdatedPayload>(
      hostSocket2,
      SOCKET_EVENTS.ROOM_UPDATED,
      0,
    );
    guestSocket.disconnect();
    const discState = await guestDiscEvent;
    expect(
      discState.room.players.find((p) => p.guestId === guest.guest.guestId)
        ?.connectionStatus,
    ).toBe('disconnected');

    const slotReleasedEvent = waitForEvent<RoomUpdatedPayload>(
      hostSocket2,
      SOCKET_EVENTS.ROOM_UPDATED,
      0,
    );
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_TTL_MS + 50);
    vi.useRealTimers();
    const releasedState = await slotReleasedEvent;
    expect(releasedState.room.players).toHaveLength(1);
    expect(releasedState.room.players[0]?.guestId).toBe(host.guest.guestId);
  });

  it('notifies connected room members and cancels pending transfers on 15-minute inactivity cleanup', async () => {
    const { baseUrl, prisma } = await startServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const guest = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');

    const hostSocket = await connectClient(baseUrl, host.cookie);
    const guestSocket = await connectClient(baseUrl, guest.cookie);

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({}),
    });
    const { room } = (await createRes.json()) as {
      room: { id: string; code: string };
    };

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

    await fetch(`${baseUrl}/api/rooms/${room.id}/host-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({ targetGuestId: guest.guest.guestId }),
    });

    // Age room beyond 15m and run cleanupInactiveLobbies
    prisma._rooms.get(room.id)!.lastActivityAt = new Date(
      Date.now() - LOBBY_INACTIVITY_TTL_MS - 5_000,
    );

    const cancelledPromise = waitForEvent<RoomHostTransferCancelledPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
    );
    const closedPromise = waitForEvent<RoomClosedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_CLOSED,
    );

    const closedIds = await lifecycle.cleanupInactiveLobbies({
      prisma: prisma as unknown as RoomLifecyclePrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
      io: io!,
    });

    expect(closedIds).toEqual([room.id]);
    expect((await cancelledPromise).hostTransfer.status).toBe('CANCELLED');
    expect(await closedPromise).toEqual({
      roomId: room.id,
      reason: 'inactive',
    });
  });
});
