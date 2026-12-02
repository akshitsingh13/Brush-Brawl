import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  acceptHostTransferResponseSchema,
  declineHostTransferResponseSchema,
  hostTransferResponseSchema,
  type ClientToServerEvents,
  type GuestIdentity,
  type RoomHostTransferAcceptedPayload,
  type RoomHostTransferCancelledPayload,
  type RoomHostTransferDeclinedPayload,
  type RoomHostTransferExpiredPayload,
  type RoomHostTransferRequestedPayload,
  type RoomUpdatedPayload,
  type ServerToClientEvents,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type { GuestPrismaClient } from '../dist/modules/guest/guest.service.js';
import {
  HOST_TRANSFER_TTL_MS,
  HostTransferStore,
} from '../dist/modules/rooms/hostTransfer.store.js';
import { JoinRequestStore } from '../dist/modules/rooms/joinRequests.store.js';
import {
  acceptHostTransfer,
  declineHostTransfer,
  kickPlayer,
  leaveRoom,
  requestHostTransfer,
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
    guest?: GuestIdentity;
    status?: string;
  },
): StoredRoom {
  const now = new Date();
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
    isReady: false,
    joinedAt: now,
    leftAt: null,
  });
  if (options.guest) {
    prisma._memberships.set(`${room.id}:${options.guest.guestId}`, {
      id: `mem_${room.id}_${options.guest.guestId}`,
      roomId: room.id,
      guestId: options.guest.guestId,
      isReady: false,
      joinedAt: new Date(now.getTime() + 1_000),
      leftAt: null,
    });
  }
  return room;
}

describe('M1.5b confirmed manual host transfer service', () => {
  let transferStore: HostTransferStore;
  let joinStore: JoinRequestStore;

  beforeEach(() => {
    transferStore = new HostTransferStore();
    joinStore = new JoinRequestStore();
  });

  afterEach(() => {
    transferStore.clearAll();
    joinStore.clearAll();
  });

  it('allows only host to initiate, enforces single pending transfer, and transfers only on target accept', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const target = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const outsider = seedGuest(prisma, 'guest_3', 'Outsider');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest: target,
    });

    // Non-host cannot initiate
    await expect(
      requestHostTransfer(target, room.id, host.guestId, {
        prisma: prisma as unknown as RoomsPrismaClient,
        hostTransferStore: transferStore,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // Host cannot transfer to self
    await expect(
      requestHostTransfer(host, room.id, host.guestId, {
        prisma: prisma as unknown as RoomsPrismaClient,
        hostTransferStore: transferStore,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

    // Target must be active room member
    await expect(
      requestHostTransfer(host, room.id, outsider.guestId, {
        prisma: prisma as unknown as RoomsPrismaClient,
        hostTransferStore: transferStore,
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    // Initiate transfer -> hostId unchanged while pending
    const pending = await requestHostTransfer(host, room.id, target.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
      hostTransferStore: transferStore,
    });
    expect(pending.status).toBe('PENDING');
    expect(prisma._rooms.get(room.id)?.hostId).toBe(host.guestId);

    // Second pending transfer in same room is rejected
    await expect(
      requestHostTransfer(host, room.id, target.guestId, {
        prisma: prisma as unknown as RoomsPrismaClient,
        hostTransferStore: transferStore,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Unintended guests (host or outsider) cannot accept or decline
    await expect(
      acceptHostTransfer(
        host,
        { roomId: room.id, transferId: pending.transferId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          hostTransferStore: transferStore,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    await expect(
      declineHostTransfer(
        outsider,
        { roomId: room.id, transferId: pending.transferId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          hostTransferStore: transferStore,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // Target accepts -> hostId updates atomically
    const accepted = await acceptHostTransfer(
      target,
      { roomId: room.id, transferId: pending.transferId },
      {
        prisma: prisma as unknown as RoomsPrismaClient,
        hostTransferStore: transferStore,
      },
    );
    expect(accepted.hostTransfer.status).toBe('ACCEPTED');
    expect(accepted.room.hostId).toBe(target.guestId);
    expect(prisma._rooms.get(room.id)?.hostId).toBe(target.guestId);
    expect(transferStore.getPendingCount()).toBe(0);

    // Duplicate accept fails with 404
    await expect(
      acceptHostTransfer(
        target,
        { roomId: room.id, transferId: pending.transferId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          hostTransferStore: transferStore,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });

  it('keeps original host on decline and rejects expired responses', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const target = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const baseMs = new Date('2026-01-01T00:00:00.000Z').getTime();
    let nowMs = baseMs;

    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest: target,
    });

    const pending1 = await requestHostTransfer(host, room.id, target.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
      hostTransferStore: transferStore,
      now: () => new Date(nowMs),
    });

    const declined = await declineHostTransfer(
      target,
      { roomId: room.id, transferId: pending1.transferId },
      {
        prisma: prisma as unknown as RoomsPrismaClient,
        hostTransferStore: transferStore,
        now: () => new Date(nowMs + 1_000),
      },
    );
    expect(declined.hostTransfer.status).toBe('DECLINED');
    expect(prisma._rooms.get(room.id)?.hostId).toBe(host.guestId);

    // Duplicate decline rejected
    await expect(
      declineHostTransfer(
        target,
        { roomId: room.id, transferId: pending1.transferId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          hostTransferStore: transferStore,
          now: () => new Date(nowMs + 2_000),
        },
      ),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    // New transfer expires after 30s
    const pending2 = await requestHostTransfer(host, room.id, target.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
      hostTransferStore: transferStore,
      now: () => new Date(nowMs + 3_000),
    });

    nowMs = nowMs + 3_000 + HOST_TRANSFER_TTL_MS;
    await expect(
      acceptHostTransfer(
        target,
        { roomId: room.id, transferId: pending2.transferId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          hostTransferStore: transferStore,
          now: () => new Date(nowMs),
        },
      ),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    expect(prisma._rooms.get(room.id)?.hostId).toBe(host.guestId);
  });

  it('cancels pending transfer on leave or kick and serializes concurrent accept vs leave/kick', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostUser');
    const target = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABC234',
      host,
      guest: target,
    });

    // Cancel on kick
    const p1 = await requestHostTransfer(host, room.id, target.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
      hostTransferStore: transferStore,
    });
    expect(transferStore.getPendingCount()).toBe(1);

    await kickPlayer(host, room.id, target.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
      hostTransferStore: transferStore,
    });
    expect(transferStore.getPendingCount()).toBe(0);
    await expect(
      acceptHostTransfer(
        target,
        { roomId: room.id, transferId: p1.transferId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          hostTransferStore: transferStore,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    // Re-add target and test concurrent accept vs leaveRoom
    prisma._memberships.set(`${room.id}:${target.guestId}`, {
      id: 'mem_rejoin',
      roomId: room.id,
      guestId: target.guestId,
      isReady: false,
      joinedAt: new Date(),
      leftAt: null,
    });
    const p2 = await requestHostTransfer(host, room.id, target.guestId, {
      prisma: prisma as unknown as RoomsPrismaClient,
      hostTransferStore: transferStore,
    });

    const originalFindUnique = prisma.room.findUnique;
    prisma.room.findUnique = vi.fn(async (args) => {
      const res = await originalFindUnique(args);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return res;
    });

    const [leaveResult, acceptResult] = await Promise.allSettled([
      leaveRoom(host, room.id, {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: joinStore,
        hostTransferStore: transferStore,
      }),
      acceptHostTransfer(
        target,
        { roomId: room.id, transferId: p2.transferId },
        {
          prisma: prisma as unknown as RoomsPrismaClient,
          hostTransferStore: transferStore,
        },
      ),
    ]);

    expect(leaveResult.status).toBe('fulfilled');
    expect(acceptResult.status).toBe('rejected');
    expect((acceptResult as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 409,
      code: 'CONFLICT',
    });
    expect(prisma._rooms.get(room.id)?.hostId).toBe(target.guestId);
    expect(transferStore.getPendingCount()).toBe(0);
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

describe('M1.5b HTTP and Socket.IO integration', () => {
  let httpServer: HttpServer | null = null;
  let io: TypedSocketServer | null = null;
  let joinStore: JoinRequestStore;
  let transferStore: HostTransferStore;
  const openSockets: TypedClientSocket[] = [];

  beforeEach(() => {
    joinStore = new JoinRequestStore();
    transferStore = new HostTransferStore();
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const socket of openSockets) {
      socket.disconnect();
    }
    openSockets.length = 0;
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
      getSocketServer: () => ioRef.current,
    });
    httpServer = createServer(app);
    const socketServer = createSocketServer(httpServer, {
      prisma: prisma as unknown as GuestPrismaClient,
      joinRequestStore: joinStore,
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

  it('rejects unauthenticated host-transfer HTTP requests', async () => {
    const { baseUrl } = await startServer();

    const initRes = await fetch(`${baseUrl}/api/rooms/room_1/host-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetGuestId: 'guest_2' }),
    });
    expect(initRes.status).toBe(401);

    const acceptRes = await fetch(
      `${baseUrl}/api/rooms/room_1/host-transfer/tr_1/accept`,
      { method: 'POST' },
    );
    expect(acceptRes.status).toBe(401);

    const declineRes = await fetch(
      `${baseUrl}/api/rooms/room_1/host-transfer/tr_1/decline`,
      { method: 'POST' },
    );
    expect(declineRes.status).toBe(401);
  });

  it('delivers host-transfer Socket.IO events with room isolation across accept, decline, cancel, and expiry', async () => {
    const { baseUrl } = await startServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const guest = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');
    const otherRoomGuest = await createGuestSession(
      baseUrl,
      'OtherHost',
      'spark',
    );

    const hostSocket = await connectClient(baseUrl, host.cookie);
    const guestSocket = await connectClient(baseUrl, guest.cookie);
    const otherSocket = await connectClient(baseUrl, otherRoomGuest.cookie);

    const otherEvents: string[] = [];
    for (const evt of [
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_ACCEPTED,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_DECLINED,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_EXPIRED,
    ]) {
      otherSocket.on(evt, () => otherEvents.push(evt));
    }

    // Create room 1 and room 2
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({}),
    });
    const { room } = (await createRes.json()) as {
      room: { id: string; code: string };
    };

    await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: otherRoomGuest.cookie,
      },
      body: JSON.stringify({}),
    });

    // Guest joins room 1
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

    // 1. Host requests transfer -> guest receives REQUESTED, then declines -> both receive DECLINED
    const reqPromise1 = waitForEvent<RoomHostTransferRequestedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED,
    );
    const init1 = await fetch(`${baseUrl}/api/rooms/${room.id}/host-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({ targetGuestId: guest.guest.guestId }),
    });
    expect(init1.status).toBe(201);
    const parsedInit1 = hostTransferResponseSchema.parse(await init1.json());
    expect((await reqPromise1).hostTransfer.transferId).toBe(
      parsedInit1.hostTransfer.transferId,
    );

    const declinedPromise = waitForEvent<RoomHostTransferDeclinedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_DECLINED,
    );
    const declineRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/host-transfer/${parsedInit1.hostTransfer.transferId}/decline`,
      { method: 'POST', headers: { Cookie: guest.cookie } },
    );
    expect(declineRes.status).toBe(200);
    declineHostTransferResponseSchema.parse(await declineRes.json());
    expect((await declinedPromise).hostTransfer.status).toBe('DECLINED');

    // 2. Host requests transfer again -> guest accepts -> ACCEPTED + ROOM_UPDATED
    const reqPromise2 = waitForEvent<RoomHostTransferRequestedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED,
    );
    const init2 = await fetch(`${baseUrl}/api/rooms/${room.id}/host-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({ targetGuestId: guest.guest.guestId }),
    });
    const parsedInit2 = hostTransferResponseSchema.parse(await init2.json());
    await reqPromise2;

    const acceptedPromise = waitForEvent<RoomHostTransferAcceptedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_ACCEPTED,
    );
    const updatedPromise = waitForEvent<RoomUpdatedPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
    );
    const acceptRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/host-transfer/${parsedInit2.hostTransfer.transferId}/accept`,
      { method: 'POST', headers: { Cookie: guest.cookie } },
    );
    expect(acceptRes.status).toBe(200);
    const parsedAccept = acceptHostTransferResponseSchema.parse(
      await acceptRes.json(),
    );
    expect(parsedAccept.room.hostId).toBe(guest.guest.guestId);
    expect((await acceptedPromise).hostTransfer.status).toBe('ACCEPTED');
    expect((await updatedPromise).room.hostId).toBe(guest.guest.guestId);

    // 3. New host initiates transfer -> expires at 30s -> EXPIRED
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const reqPromise3 = waitForEvent<RoomHostTransferRequestedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED,
      0,
    );
    const init3 = await fetch(`${baseUrl}/api/rooms/${room.id}/host-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guest.cookie },
      body: JSON.stringify({ targetGuestId: host.guest.guestId }),
    });
    expect(init3.status).toBe(201);
    await reqPromise3;

    const expiredPromise = waitForEvent<RoomHostTransferExpiredPayload>(
      guestSocket,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_EXPIRED,
      0,
    );
    await vi.advanceTimersByTimeAsync(HOST_TRANSFER_TTL_MS + 50);
    vi.useRealTimers();
    expect((await expiredPromise).hostTransfer.status).toBe('EXPIRED');

    // 4. New host initiates transfer -> kicks old host -> CANCELLED
    const init4 = await fetch(`${baseUrl}/api/rooms/${room.id}/host-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guest.cookie },
      body: JSON.stringify({ targetGuestId: host.guest.guestId }),
    });
    expect(init4.status).toBe(201);

    const cancelledPromise = waitForEvent<RoomHostTransferCancelledPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
    );
    const kickRes = await fetch(`${baseUrl}/api/rooms/${room.id}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guest.cookie },
      body: JSON.stringify({ guestId: host.guest.guestId }),
    });
    expect(kickRes.status).toBe(200);
    expect((await cancelledPromise).hostTransfer.status).toBe('CANCELLED');

    expect(otherEvents).toEqual([]);
  });
});
