import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CHAT_MESSAGE_MAX_LENGTH,
  CHAT_RATE_LIMIT_MS,
  SOCKET_EVENTS,
  chatHistoryResponseSchema,
  chatMessageResponseSchema,
  roomResponseSchema,
  type ClientToServerEvents,
  type GuestIdentity,
  type RoomUpdatedPayload,
  type ServerToClientEvents,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { createApp } from '../src/app.js';
import type { GuestPrismaClient } from '../src/modules/guest/guest.service.js';
import { HostTransferStore } from '../src/modules/rooms/hostTransfer.store.js';
import { JoinRequestStore } from '../src/modules/rooms/joinRequests.store.js';
import { LobbyChatStore } from '../src/modules/rooms/lobbyChat.store.js';
import {
  RoomLifecycleManager,
  type RoomLifecyclePrismaClient,
} from '../src/modules/rooms/roomLifecycle.manager.js';
import {
  getLobbyChatHistory,
  kickPlayer,
  leaveRoom,
  sendLobbyChatMessage,
  setPlayerReady,
  updateRoomSettings,
  type RoomsPrismaClient,
} from '../src/modules/rooms/rooms.service.js';
import {
  createSocketServer,
  type TypedSocketServer,
} from '../src/sockets/index.js';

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
              : undefined,
          };
        }
        return { ...m };
      });
  }

  const roomDelegate = {
    findFirst: vi.fn(
      async ({
        where,
        include,
      }: {
        where: {
          code?: string;
          closedAt?: null;
          memberships?: { some?: { guestId?: string; leftAt?: null } };
        };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
      }) => {
        const match = Array.from(rooms.values()).find((room) => {
          if (where.code !== undefined && room.code !== where.code) {
            return false;
          }
          if (where.closedAt === null && room.closedAt !== null) {
            return false;
          }
          if (where.memberships?.some) {
            const targetGuestId = where.memberships.some.guestId;
            const requireActive = where.memberships.some.leftAt === null;
            const hasMembership = Array.from(memberships.values()).some(
              (m) =>
                m.roomId === room.id &&
                (targetGuestId === undefined || m.guestId === targetGuestId) &&
                (!requireActive || m.leftAt === null),
            );
            if (!hasMembership) {
              return false;
            }
          }
          return true;
        });

        if (!match) {
          return null;
        }
        return {
          ...match,
          memberships: include?.memberships
            ? buildMembershipsInclude(match.id, include.memberships)
            : undefined,
        };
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
    findMany: vi.fn(async () => []),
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
          lastActivityAt: Date;
          memberships?: { create: { guestId: string; isReady: boolean } };
        };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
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
          lastActivityAt: data.lastActivityAt ?? now,
          closedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        rooms.set(room.id, room);

        if (data.memberships?.create) {
          const m = data.memberships.create;
          memberships.set(`${room.id}:${m.guestId}`, {
            id: `mem_${nextMembershipId++}`,
            roomId: room.id,
            guestId: m.guestId,
            isReady: m.isReady,
            joinedAt: now,
            leftAt: null,
          });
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
          code?: string;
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
        if (data.hostId !== undefined) room.hostId = data.hostId;
        if (data.code !== undefined) room.code = data.code;
        if (data.joinOpen !== undefined) room.joinOpen = data.joinOpen;
        if (data.difficulty !== undefined) room.difficulty = data.difficulty;
        if (data.rounds !== undefined) room.rounds = data.rounds;
        if (data.roundDurationSeconds !== undefined) {
          room.roundDurationSeconds = data.roundDurationSeconds;
        }
        if (data.closedAt !== undefined) room.closedAt = data.closedAt;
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
        if (data.leftAt !== undefined) existing.leftAt = data.leftAt;
        if (data.isReady !== undefined) existing.isReady = data.isReady;
        return { ...existing };
      },
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { roomId: string; leftAt?: null };
        data: { isReady?: boolean; leftAt?: Date };
      }) => {
        let count = 0;
        for (const m of memberships.values()) {
          if (m.roomId !== where.roomId) continue;
          if (where.leftAt === null && m.leftAt !== null) continue;
          if (data.isReady !== undefined) m.isReady = data.isReady;
          if (data.leftAt !== undefined) m.leftAt = data.leftAt;
          count += 1;
        }
        return { count };
      },
    ),
    create: vi.fn(
      async ({
        data,
      }: {
        data: { roomId: string; guestId: string; isReady: boolean };
      }) => {
        const created: StoredMembership = {
          id: `mem_${nextMembershipId++}`,
          roomId: data.roomId,
          guestId: data.guestId,
          isReady: data.isReady,
          joinedAt: new Date(),
          leftAt: null,
        };
        memberships.set(`${data.roomId}:${data.guestId}`, created);
        return { ...created };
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

  const guestDelegate = {
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { id?: string; sessionTokenHash?: string };
      }) => {
        if (where.id) {
          const g = guests.get(where.id);
          return g ? { ...g } : null;
        }
        if (where.sessionTokenHash) {
          const g = Array.from(guests.values()).find(
            (item) => item.sessionTokenHash === where.sessionTokenHash,
          );
          return g ? { ...g } : null;
        }
        return null;
      },
    ),
    create: vi.fn(
      async ({
        data,
      }: {
        data: { username: string; avatar: string; sessionTokenHash: string };
      }) => {
        const now = new Date();
        const created: StoredGuest = {
          id: `guest_${nextGuestId++}`,
          username: data.username,
          avatar: data.avatar,
          sessionTokenHash: data.sessionTokenHash,
          createdAt: now,
          updatedAt: now,
          lastSeenAt: now,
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
  };

  return {
    guest: guestDelegate,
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

describe('M1.7 ready state & lobby chat service', () => {
  let chatStore: LobbyChatStore;
  let joinStore: JoinRequestStore;
  let transferStore: HostTransferStore;

  beforeEach(() => {
    chatStore = new LobbyChatStore();
    joinStore = new JoinRequestStore();
    transferStore = new HostTransferStore();
  });

  afterEach(() => {
    chatStore.clearAll();
    joinStore.clearAll();
    transferStore.clearAll();
  });

  it('toggles readiness for active members in LOBBY, is idempotent, and rejects non-members or non-LOBBY rooms', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostOne');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const outsider = seedGuest(prisma, 'guest_3', 'Outsider');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABCD23',
      host,
      guest,
    });

    const deps = {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
      lobbyChatStore: chatStore,
    };

    const r1 = await setPlayerReady(host, room.id, true, deps);
    expect(r1.players.find((p) => p.guestId === host.guestId)?.isReady).toBe(
      true,
    );
    expect(r1.players.find((p) => p.guestId === guest.guestId)?.isReady).toBe(
      false,
    );

    // Idempotent repeat
    const r2 = await setPlayerReady(host, room.id, true, deps);
    expect(r2.players.find((p) => p.guestId === host.guestId)?.isReady).toBe(
      true,
    );

    // Second player readies up, then un-readies
    const r3 = await setPlayerReady(guest, room.id, true, deps);
    expect(r3.players.every((p) => p.isReady)).toBe(true);

    const r4 = await setPlayerReady(guest, room.id, false, deps);
    expect(r4.players.find((p) => p.guestId === guest.guestId)?.isReady).toBe(
      false,
    );

    // Non-member rejected with 403
    await expect(
      setPlayerReady(outsider, room.id, true, deps),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Non-LOBBY rejected with 409
    room.status = 'ROUND_DRAWING';
    await expect(
      setPlayerReady(host, room.id, false, deps),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('resets readiness on settings change and kick', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostOne');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABCD23',
      host,
      guest,
    });

    const deps = {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
      lobbyChatStore: chatStore,
    };

    await setPlayerReady(host, room.id, true, deps);
    await setPlayerReady(guest, room.id, true, deps);

    const afterSettings = await updateRoomSettings(
      host,
      room.id,
      { difficulty: 'hard', rounds: 5, roundDurationSeconds: 90 },
      deps,
    );
    expect(afterSettings.players.every((p) => !p.isReady)).toBe(true);

    // Ready up again, then kick guest -> remaining host readiness resets
    await setPlayerReady(host, room.id, true, deps);
    await setPlayerReady(guest, room.id, true, deps);
    const afterKick = await kickPlayer(host, room.id, guest.guestId, deps);
    expect(afterKick.room.players).toHaveLength(1);
    expect(afterKick.room.players[0]?.isReady).toBe(false);
  });

  it('validates chat length, enforces 3-second rate limit per sender, and clears history on room close', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostOne');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const outsider = seedGuest(prisma, 'guest_3', 'Outsider');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABCD23',
      host,
      guest,
    });

    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    try {
      const deps = {
        prisma: prisma as unknown as RoomsPrismaClient,
        joinRequestStore: joinStore,
        hostTransferStore: transferStore,
        lobbyChatStore: chatStore,
      };

      // Empty / whitespace rejected
      await expect(
        sendLobbyChatMessage(host, room.id, '   ', deps),
      ).rejects.toBeInstanceOf(ZodError);

      // >200 chars rejected
      await expect(
        sendLobbyChatMessage(
          host,
          room.id,
          'a'.repeat(CHAT_MESSAGE_MAX_LENGTH + 1),
          deps,
        ),
      ).rejects.toBeInstanceOf(ZodError);

      // Non-member rejected
      await expect(
        sendLobbyChatMessage(outsider, room.id, 'Hello!', deps),
      ).rejects.toMatchObject({ statusCode: 403 });
      await expect(
        getLobbyChatHistory(outsider, room.id, deps),
      ).rejects.toMatchObject({ statusCode: 403 });

      // Valid send
      const sent = await sendLobbyChatMessage(
        host,
        room.id,
        '  Hello!  ',
        deps,
      );
      expect(sent.message.text).toBe('Hello!');
      expect(sent.message.senderGuestId).toBe(host.guestId);
      expect(sent.message.senderUsername).toBe(host.username);

      // Second message within 3 seconds is rate-limited
      vi.advanceTimersByTime(CHAT_RATE_LIMIT_MS - 500);
      await expect(
        sendLobbyChatMessage(host, room.id, 'Too fast', deps),
      ).rejects.toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });

      // Other player can send independently without hitting host's rate limit
      const guestSent = await sendLobbyChatMessage(
        guest,
        room.id,
        'Hi host!',
        deps,
      );
      expect(guestSent.message.senderGuestId).toBe(guest.guestId);

      // After 3 seconds, host can send again
      vi.advanceTimersByTime(600);
      const secondHostMsg = await sendLobbyChatMessage(
        host,
        room.id,
        'Ready when you are',
        deps,
      );
      expect(secondHostMsg.message.text).toBe('Ready when you are');

      const history = await getLobbyChatHistory(guest, room.id, deps);
      expect(history.messages.map((m) => m.text)).toEqual([
        'Hello!',
        'Hi host!',
        'Ready when you are',
      ]);

      // Room closure clears ephemeral chat history
      await leaveRoom(guest, room.id, deps);
      await leaveRoom(host, room.id, deps);
      expect(chatStore.getMessages(room.id)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('M1.7 HTTP & Socket.IO integration', () => {
  type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

  const openServers: HttpServer[] = [];
  const openSocketServers: TypedSocketServer[] = [];
  const openSockets: TypedClientSocket[] = [];
  const lifecycleManagers: RoomLifecycleManager[] = [];

  afterEach(async () => {
    for (const s of openSockets.splice(0)) {
      s.disconnect();
    }
    for (const lm of lifecycleManagers.splice(0)) {
      lm.clearAll();
    }
    for (const io of openSocketServers.splice(0)) {
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
    for (const srv of openServers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  async function startServer() {
    const prisma = createInMemoryPrisma();
    const joinRequestStore = new JoinRequestStore();
    const hostTransferStore = new HostTransferStore();
    const lobbyChatStore = new LobbyChatStore();

    let ioRef: TypedSocketServer | null = null;
    const lifecycleManager = new RoomLifecycleManager();
    lifecycleManagers.push(lifecycleManager);

    const app = createApp({
      isProduction: false,
      prisma: prisma as unknown as GuestPrismaClient &
        Partial<RoomsPrismaClient>,
      joinRequestStore,
      hostTransferStore,
      lobbyChatStore,
      lifecycleManager,
      getSocketServer: () => ioRef ?? undefined,
    });
    const httpServer = createServer(app);
    ioRef = createSocketServer(httpServer, {
      prisma: prisma as unknown as GuestPrismaClient &
        Partial<RoomLifecyclePrismaClient>,
      joinRequestStore,
      hostTransferStore,
      lobbyChatStore,
      lifecycleManager,
    });

    openServers.push(httpServer);
    openSocketServers.push(ioRef);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${addr.port}`,
      prisma,
      lobbyChatStore,
    };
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

  it('rejects unauthenticated ready and chat requests', async () => {
    const { baseUrl } = await startServer();

    const readyRes = await fetch(`${baseUrl}/api/rooms/room_1/ready`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isReady: true }),
    });
    expect(readyRes.status).toBe(401);

    const chatGetRes = await fetch(`${baseUrl}/api/rooms/room_1/chat`);
    expect(chatGetRes.status).toBe(401);

    const chatPostRes = await fetch(`${baseUrl}/api/rooms/room_1/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hi' }),
    });
    expect(chatPostRes.status).toBe(401);
  });

  it('broadcasts ready updates and lobby chat over Socket.IO with room isolation and reconnect history', async () => {
    const { baseUrl } = await startServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const guest = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');
    const outsider = await createGuestSession(baseUrl, 'OtherRoom', 'spark');

    const hostSocket = await connectClient(baseUrl, host.cookie);
    const guestSocket = await connectClient(baseUrl, guest.cookie);
    const outsiderSocket = await connectClient(baseUrl, outsider.cookie);

    const outsiderMessages: unknown[] = [];
    outsiderSocket.on(SOCKET_EVENTS.CHAT_MESSAGE, (p) =>
      outsiderMessages.push(p),
    );

    // Host creates room 1; outsider creates room 2
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: host.cookie,
      },
      body: JSON.stringify({}),
    });
    expect(createRes.status).toBe(201);
    const createdRoom = roomResponseSchema.parse(await createRes.json()).room;

    const outsiderRoomRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: outsider.cookie,
      },
      body: JSON.stringify({}),
    });
    expect(outsiderRoomRes.status).toBe(201);

    // Guest joins room 1
    const joinRes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: guest.cookie,
      },
      body: JSON.stringify({ code: createdRoom.code }),
    });
    expect(joinRes.status).toBe(201);
    const joinBody = (await joinRes.json()) as {
      joinRequest: { requestId: string };
    };
    const approveRes = await fetch(
      `${baseUrl}/api/rooms/${createdRoom.id}/join-requests/${joinBody.joinRequest.requestId}/approve`,
      { method: 'POST', headers: { cookie: host.cookie } },
    );
    expect(approveRes.status).toBe(200);

    // Toggle ready via HTTP and verify room:updated arrives on guest socket
    const readyUpdatePromise = new Promise<RoomUpdatedPayload>((resolve) => {
      const handler = (payload: RoomUpdatedPayload) => {
        const hostPlayer = payload.room.players.find(
          (p) => p.guestId === host.guest.guestId,
        );
        if (hostPlayer?.isReady) {
          guestSocket.off(SOCKET_EVENTS.ROOM_UPDATED, handler);
          resolve(payload);
        }
      };
      guestSocket.on(SOCKET_EVENTS.ROOM_UPDATED, handler);
    });

    const readyRes = await fetch(
      `${baseUrl}/api/rooms/${createdRoom.id}/ready`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: host.cookie,
        },
        body: JSON.stringify({ isReady: true }),
      },
    );
    expect(readyRes.status).toBe(200);
    const readyPayload = await readyUpdatePromise;
    expect(
      readyPayload.room.players.find((p) => p.guestId === host.guest.guestId)
        ?.isReady,
    ).toBe(true);

    // Send chat via Socket.IO chat:send (with spoofed extra fields ignored by server)
    const guestChatPromise = new Promise<string>((resolve) => {
      guestSocket.once(SOCKET_EVENTS.CHAT_MESSAGE, (payload) => {
        resolve(`${payload.message.senderGuestId}:${payload.message.text}`);
      });
    });

    const ack = await new Promise<{
      ok: boolean;
      code?: string;
      message?: { senderGuestId: string; text: string };
    }>((resolve) => {
      hostSocket.emit(
        SOCKET_EVENTS.CHAT_SEND,
        {
          roomId: createdRoom.id,
          text: 'Good luck!',
          senderGuestId: outsider.guest.guestId,
        } as unknown as { roomId: string; text: string },
        (res) => resolve(res),
      );
    });

    expect(ack.ok).toBe(true);
    expect(await guestChatPromise).toBe(`${host.guest.guestId}:Good luck!`);

    // Guest replies via HTTP POST /api/rooms/:roomId/chat
    const hostChatPromise = new Promise<string>((resolve) => {
      hostSocket.once(SOCKET_EVENTS.CHAT_MESSAGE, (payload) => {
        resolve(payload.message.text);
      });
    });

    const postChatRes = await fetch(
      `${baseUrl}/api/rooms/${createdRoom.id}/chat`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: guest.cookie,
        },
        body: JSON.stringify({ text: 'You too!' }),
      },
    );
    expect(postChatRes.status).toBe(201);
    const parsedPost = chatMessageResponseSchema.parse(
      await postChatRes.json(),
    );
    expect(parsedPost.message.senderGuestId).toBe(guest.guest.guestId);
    expect(await hostChatPromise).toBe('You too!');

    // Rapid spam from guest triggers 429 RATE_LIMITED
    const spamRes = await fetch(`${baseUrl}/api/rooms/${createdRoom.id}/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: guest.cookie,
      },
      body: JSON.stringify({ text: 'Spam!' }),
    });
    expect(spamRes.status).toBe(429);

    // Outsider in another room received nothing
    expect(outsiderMessages).toEqual([]);

    // History endpoint returns both messages for reconnect hydration
    const historyRes = await fetch(
      `${baseUrl}/api/rooms/${createdRoom.id}/chat`,
      { headers: { cookie: guest.cookie } },
    );
    expect(historyRes.status).toBe(200);
    const parsedHistory = chatHistoryResponseSchema.parse(
      await historyRes.json(),
    );
    expect(parsedHistory.messages.map((m) => m.text)).toEqual([
      'Good luck!',
      'You too!',
    ]);
  });

  it('handles Socket.IO player:ready and room:leave with authorization, idempotency, host transfer, room closure, and channel cleanup', async () => {
    const { baseUrl, prisma } = await startServer();
    const io = openSocketServers[openSocketServers.length - 1]!;

    const createGuestAndConnect = async (username: string) => {
      const res = await fetch(`${baseUrl}/api/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, avatar: 'brush' }),
      });
      const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
      const body = (await res.json()) as {
        guest: { guestId: string; username: string };
      };
      const socket = connectSocketClient(baseUrl, {
        autoConnect: false,
        reconnection: false,
        extraHeaders: { cookie },
      });
      openSockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', resolve);
        socket.on('connect_error', reject);
        socket.connect();
      });
      return { cookie, guest: body.guest, socket };
    };

    const host = await createGuestAndConnect('Sock_Host');
    const guest = await createGuestAndConnect('Sock_Guest');
    const outsider = await createGuestAndConnect('Sock_Out');

    const createRoomRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: host.cookie },
      body: JSON.stringify({}),
    });
    const { room: createdRoom } = (await createRoomRes.json()) as {
      room: { id: string; code: string };
    };

    const joinRes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: guest.cookie },
      body: JSON.stringify({ code: createdRoom.code }),
    });
    const { joinRequest } = (await joinRes.json()) as {
      joinRequest: { requestId: string };
    };
    const approveRes = await fetch(
      `${baseUrl}/api/rooms/${createdRoom.id}/join-requests/${joinRequest.requestId}/approve`,
      { method: 'POST', headers: { cookie: host.cookie } },
    );
    expect(approveRes.status).toBe(200);

    // Track room:updated broadcasts on guest socket
    const guestRoomUpdates: RoomUpdatedPayload[] = [];
    guest.socket.on(SOCKET_EVENTS.ROOM_UPDATED, (p) =>
      guestRoomUpdates.push(p),
    );
    const guestPlayerUpdates: unknown[] = [];
    guest.socket.on(SOCKET_EVENTS.PLAYER_UPDATED, (p) =>
      guestPlayerUpdates.push(p),
    );

    // 1. Invalid payload rejected
    const invalidReadyAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      host.socket.emit(
        SOCKET_EVENTS.PLAYER_READY,
        { isReady: 'yes' } as unknown as { isReady: boolean },
        resolve,
      );
    });
    expect(invalidReadyAck.ok).toBe(false);
    expect(invalidReadyAck.error?.code).toBe('VALIDATION_ERROR');

    // 2. Non-member outsider rejected
    const outsiderReadyAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      outsider.socket.emit(
        SOCKET_EVENTS.PLAYER_READY,
        { roomId: createdRoom.id, isReady: true },
        resolve,
      );
    });
    expect(outsiderReadyAck.ok).toBe(false);
    expect(outsiderReadyAck.error?.code).toBe('FORBIDDEN');

    // 3. Active member toggles ready via Socket.IO -> ack + single room:updated broadcast (no duplicate player:updated)
    guestRoomUpdates.length = 0;
    const readyAck1 = await new Promise<{
      ok: boolean;
      data?: { player: { guestId: string; isReady: boolean } };
    }>((resolve) => {
      host.socket.emit(SOCKET_EVENTS.PLAYER_READY, { isReady: true }, resolve);
    });
    expect(readyAck1.ok).toBe(true);
    expect(readyAck1.data?.player.guestId).toBe(host.guest.guestId);
    expect(readyAck1.data?.player.isReady).toBe(true);
    await expect.poll(() => guestRoomUpdates.length).toBe(1);
    expect(guestPlayerUpdates).toHaveLength(0);

    // 4. Repeated identical ready request is idempotent (no duplicate broadcast)
    const readyAck2 = await new Promise<{
      ok: boolean;
      data?: { player: { isReady: boolean } };
    }>((resolve) => {
      host.socket.emit(SOCKET_EVENTS.PLAYER_READY, { isReady: true }, resolve);
    });
    expect(readyAck2.ok).toBe(true);
    expect(readyAck2.data?.player.isReady).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(guestRoomUpdates).toHaveLength(1);

    // 5. Ready change rejected outside LOBBY
    const storedRoom = prisma._rooms.get(createdRoom.id)!;
    storedRoom.status = 'ROUND_ACTIVE';
    const nonLobbyAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      host.socket.emit(SOCKET_EVENTS.PLAYER_READY, { isReady: false }, resolve);
    });
    expect(nonLobbyAck.ok).toBe(false);
    expect(nonLobbyAck.error?.code).toBe('CONFLICT');
    storedRoom.status = 'LOBBY';

    // 6. Host leaves via Socket.IO -> host transfers to guest, host socket removed from room channel
    guestRoomUpdates.length = 0;
    const hostLeaveAck = await new Promise<{ ok: boolean }>((resolve) => {
      host.socket.emit(SOCKET_EVENTS.ROOM_LEAVE, resolve);
    });
    expect(hostLeaveAck.ok).toBe(true);
    await expect.poll(() => guestRoomUpdates.length).toBe(1);
    expect(guestRoomUpdates[0]!.room.hostId).toBe(guest.guest.guestId);
    expect(guestRoomUpdates[0]!.room.players).toHaveLength(1);

    const roomSocketsAfterHostLeave = await io
      .in(`room:${createdRoom.id}`)
      .fetchSockets();
    expect(roomSocketsAfterHostLeave.map((s) => s.data.guest.guestId)).toEqual([
      guest.guest.guestId,
    ]);

    // 7. Duplicate/late room:leave from host returns NOT_FOUND
    const lateLeaveAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      host.socket.emit(SOCKET_EVENTS.ROOM_LEAVE, resolve);
    });
    expect(lateLeaveAck.ok).toBe(false);
    expect(lateLeaveAck.error?.code).toBe('NOT_FOUND');

    // 8. Last member leaves via Socket.IO -> room closes cleanly and channel is empty
    const closedPromise = new Promise<{ roomId: string; reason: string }>(
      (resolve) => {
        guest.socket.once(SOCKET_EVENTS.ROOM_CLOSED, resolve);
      },
    );
    const guestLeaveAck = await new Promise<{ ok: boolean }>((resolve) => {
      guest.socket.emit(SOCKET_EVENTS.ROOM_LEAVE, resolve);
    });
    expect(guestLeaveAck.ok).toBe(true);
    const closedPayload = await closedPromise;
    expect(closedPayload).toEqual({ roomId: createdRoom.id, reason: 'empty' });
    const roomSocketsAfterClose = await io
      .in(`room:${createdRoom.id}`)
      .fetchSockets();
    expect(roomSocketsAfterClose).toHaveLength(0);
  });
});
