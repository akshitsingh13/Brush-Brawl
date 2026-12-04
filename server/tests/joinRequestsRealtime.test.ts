import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type ClientToServerEvents,
  type GuestIdentity,
  type RoomJoinApprovedPayload,
  type RoomJoinExpiredPayload,
  type RoomJoinRejectedPayload,
  type RoomJoinRequestedPayload,
  type RoomUpdatedPayload,
  type ServerToClientEvents,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type { GuestPrismaClient } from '../dist/modules/guest/guest.service.js';
import {
  JOIN_REQUEST_TTL_MS,
  JoinRequestStore,
} from '../dist/modules/rooms/joinRequests.store.js';
import { RoomLifecycleManager } from '../dist/modules/rooms/roomLifecycle.manager.js';
import type { RoomsPrismaClient } from '../dist/modules/rooms/rooms.service.js';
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

function createInMemoryRealtimePrisma() {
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
        data: {
          lastActivityAt?: Date;
          closedAt?: Date | null;
          hostId?: string;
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
        if (data.lastActivityAt) {
          room.lastActivityAt = data.lastActivityAt;
        }
        if (data.closedAt !== undefined) {
          room.closedAt = data.closedAt;
        }
        if (data.hostId !== undefined) {
          room.hostId = data.hostId;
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
  };
}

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

describe('joinRequests real-time Socket.IO integration', () => {
  let httpServer: HttpServer | null = null;
  let io: TypedSocketServer | null = null;
  let store: JoinRequestStore;
  const openSockets: TypedClientSocket[] = [];

  beforeEach(() => {
    store = new JoinRequestStore();
  });

  afterEach(async () => {
    vi.useRealTimers();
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

  async function startRealtimeServer(lifecycleManager?: RoomLifecycleManager) {
    const prisma = createInMemoryRealtimePrisma();
    const ioRef: { current?: TypedSocketServer } = {};
    const app = createApp({
      isProduction: false,
      prisma: prisma as unknown as GuestPrismaClient &
        Partial<RoomsPrismaClient>,
      joinRequestStore: store,
      lifecycleManager,
      getSocketServer: () => ioRef.current,
    });
    httpServer = createServer(app);
    const socketServer = createSocketServer(httpServer, {
      prisma: prisma as unknown as GuestPrismaClient,
      joinRequestStore: store,
      lifecycleManager,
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

  it('notifies host on join request, notifies requester on approval, emits room:updated without duplicates, and isolates bystanders', async () => {
    const { baseUrl } = await startRealtimeServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const requester = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');
    const bystander = await createGuestSession(baseUrl, 'Bystander', 'spark');

    const hostSocket = await connectClient(baseUrl, host.cookie);
    const requesterSocket = await connectClient(baseUrl, requester.cookie);
    const bystanderSocket = await connectClient(baseUrl, bystander.cookie);

    const bystanderEvents: string[] = [];
    for (const eventName of [
      SOCKET_EVENTS.ROOM_JOIN_REQUESTED,
      SOCKET_EVENTS.ROOM_JOIN_APPROVED,
      SOCKET_EVENTS.ROOM_JOIN_REJECTED,
      SOCKET_EVENTS.ROOM_JOIN_EXPIRED,
      SOCKET_EVENTS.ROOM_UPDATED,
    ]) {
      bystanderSocket.on(eventName, () => {
        bystanderEvents.push(eventName);
      });
    }

    // Host creates room
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({}),
    });
    expect(createRes.status).toBe(201);
    const { room } = (await createRes.json()) as {
      room: { id: string; code: string };
    };

    // Bystander tries to spoof joining the room channel via socket emit
    bystanderSocket.emit(SOCKET_EVENTS.ROOM_JOIN, { code: room.code });
    (
      bystanderSocket as unknown as { emit: (e: string, p: unknown) => void }
    ).emit('join', room.id);

    // Requester submits join request -> host receives ROOM_JOIN_REQUESTED
    const hostRequestedPromise = waitForEvent<RoomJoinRequestedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_JOIN_REQUESTED,
    );
    const joinRes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: requester.cookie,
      },
      body: JSON.stringify({ code: room.code }),
    });
    expect(joinRes.status).toBe(201);

    const requestedPayload = await hostRequestedPromise;
    expect(requestedPayload.joinRequest.roomId).toBe(room.id);
    expect(requestedPayload.joinRequest.requester).toEqual(requester.guest);

    // Track counts to verify no duplicate notifications
    let approvedCount = 0;
    let hostUpdatedCount = 0;
    let requesterUpdatedCount = 0;
    requesterSocket.on(SOCKET_EVENTS.ROOM_JOIN_APPROVED, () => {
      approvedCount++;
    });
    hostSocket.on(SOCKET_EVENTS.ROOM_UPDATED, () => {
      hostUpdatedCount++;
    });
    requesterSocket.on(SOCKET_EVENTS.ROOM_UPDATED, () => {
      requesterUpdatedCount++;
    });

    const approvedPromise = waitForEvent<RoomJoinApprovedPayload>(
      requesterSocket,
      SOCKET_EVENTS.ROOM_JOIN_APPROVED,
    );
    const hostUpdatedPromise = waitForEvent<RoomUpdatedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
    );
    const requesterUpdatedPromise = waitForEvent<RoomUpdatedPayload>(
      requesterSocket,
      SOCKET_EVENTS.ROOM_UPDATED,
    );

    const approveRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-requests/${requestedPayload.joinRequest.requestId}/approve`,
      {
        method: 'POST',
        headers: { Cookie: host.cookie },
      },
    );
    expect(approveRes.status).toBe(200);

    const [approvedPayload, hostUpdated, requesterUpdated] = await Promise.all([
      approvedPromise,
      hostUpdatedPromise,
      requesterUpdatedPromise,
    ]);

    expect(approvedPayload.joinRequest.status).toBe('APPROVED');
    expect(approvedPayload.room.players).toHaveLength(2);
    expect(hostUpdated.room.players).toHaveLength(2);
    expect(requesterUpdated.room.players).toHaveLength(2);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(approvedCount).toBe(1);
    expect(hostUpdatedCount).toBe(1);
    expect(requesterUpdatedCount).toBe(1);
    expect(bystanderEvents).toEqual([]);
  });

  it('notifies requester on rejection without duplicate events', async () => {
    const { baseUrl } = await startRealtimeServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const requester = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');

    const hostSocket = await connectClient(baseUrl, host.cookie);
    const requesterSocket = await connectClient(baseUrl, requester.cookie);

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({}),
    });
    const { room } = (await createRes.json()) as {
      room: { id: string; code: string };
    };

    const hostRequestedPromise = waitForEvent<RoomJoinRequestedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_JOIN_REQUESTED,
    );
    await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: requester.cookie,
      },
      body: JSON.stringify({ code: room.code }),
    });
    const { joinRequest } = await hostRequestedPromise;

    let rejectedCount = 0;
    requesterSocket.on(SOCKET_EVENTS.ROOM_JOIN_REJECTED, () => {
      rejectedCount++;
    });
    const rejectedPromise = waitForEvent<RoomJoinRejectedPayload>(
      requesterSocket,
      SOCKET_EVENTS.ROOM_JOIN_REJECTED,
    );

    const rejectRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-requests/${joinRequest.requestId}/reject`,
      {
        method: 'POST',
        headers: { Cookie: host.cookie },
      },
    );
    expect(rejectRes.status).toBe(200);

    const rejectedPayload = await rejectedPromise;
    expect(rejectedPayload.joinRequest.status).toBe('REJECTED');
    expect(rejectedPayload.cooldownUntil).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rejectedCount).toBe(1);
  });

  it('notifies requester on 30-second expiry and handles host disconnect safely', async () => {
    const { baseUrl } = await startRealtimeServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const requester = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');

    const hostSocket = await connectClient(baseUrl, host.cookie);
    const requesterSocket = await connectClient(baseUrl, requester.cookie);

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({}),
    });
    const { room } = (await createRes.json()) as {
      room: { id: string; code: string };
    };

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const hostRequestedPromise = waitForEvent<RoomJoinRequestedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_JOIN_REQUESTED,
    );
    await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: requester.cookie,
      },
      body: JSON.stringify({ code: room.code }),
    });
    const { joinRequest } = await hostRequestedPromise;

    // Host disconnects while request is pending
    hostSocket.disconnect();
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.getPendingCount()).toBe(1);

    const expiredPromise = waitForEvent<RoomJoinExpiredPayload>(
      requesterSocket,
      SOCKET_EVENTS.ROOM_JOIN_EXPIRED,
      0,
    );

    await vi.advanceTimersByTimeAsync(JOIN_REQUEST_TTL_MS + 50);
    vi.useRealTimers();

    const expiredPayload = await expiredPromise;
    expect(expiredPayload.joinRequest.requestId).toBe(joinRequest.requestId);
    expect(expiredPayload.joinRequest.status).toBe('EXPIRED');
    expect(store.getPendingCount()).toBe(0);
  });

  it('cancels pending request when requester disconnects last socket, but preserves it when another socket remains open', async () => {
    const { baseUrl } = await startRealtimeServer();
    const host = await createGuestSession(baseUrl, 'HostOne', 'brush');
    const requester = await createGuestSession(baseUrl, 'GuestTwo', 'pencil');

    const hostSocket = await connectClient(baseUrl, host.cookie);
    const requesterSocket1 = await connectClient(baseUrl, requester.cookie);
    const requesterSocket2 = await connectClient(baseUrl, requester.cookie);

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({}),
    });
    const { room } = (await createRes.json()) as {
      room: { id: string; code: string };
    };

    // Join request 1 with 2 sockets open
    const hostRequested1 = waitForEvent<RoomJoinRequestedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_JOIN_REQUESTED,
    );
    await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: requester.cookie,
      },
      body: JSON.stringify({ code: room.code }),
    });
    const { joinRequest: req1 } = await hostRequested1;

    // Closing one of two sockets keeps the pending request alive
    requesterSocket1.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(store.getPendingCount()).toBe(1);

    // Closing the last socket cancels the pending request
    requesterSocket2.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(store.getPendingCount()).toBe(0);

    // Approving cancelled request fails with 404
    const approveCancelled = await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-requests/${req1.requestId}/approve`,
      {
        method: 'POST',
        headers: { Cookie: host.cookie },
      },
    );
    expect(approveCancelled.status).toBe(404);

    // Reconnect with two sockets, close one, and verify remaining socket still receives approval
    const requesterSocket3 = await connectClient(baseUrl, requester.cookie);
    const requesterSocket4 = await connectClient(baseUrl, requester.cookie);

    const hostRequested2 = waitForEvent<RoomJoinRequestedPayload>(
      hostSocket,
      SOCKET_EVENTS.ROOM_JOIN_REQUESTED,
    );
    await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: requester.cookie,
      },
      body: JSON.stringify({ code: room.code }),
    });
    const { joinRequest: req2 } = await hostRequested2;

    requesterSocket3.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const approvedPromise = waitForEvent<RoomJoinApprovedPayload>(
      requesterSocket4,
      SOCKET_EVENTS.ROOM_JOIN_APPROVED,
    );
    const approveRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/join-requests/${req2.requestId}/approve`,
      {
        method: 'POST',
        headers: { Cookie: host.cookie },
      },
    );
    expect(approveRes.status).toBe(200);
    const approved = await approvedPromise;
    expect(approved.joinRequest.requestId).toBe(req2.requestId);
    expect(approved.joinRequest.status).toBe('APPROVED');
  });

  it('marks room membership as left without transaction errors when grace period expires', async () => {
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const lifecycleManager = new RoomLifecycleManager();

    try {
      const { baseUrl, prisma } = await startRealtimeServer(lifecycleManager);
      const host = await createGuestSession(baseUrl, 'GraceHost', 'brush');
      const hostSocket = await connectClient(baseUrl, host.cookie);

      const createRes = await fetch(`${baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
        body: JSON.stringify({}),
      });
      const { room } = (await createRes.json()) as {
        room: { id: string; code: string; hostId: string };
      };

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        hostSocket.disconnect();
        await expect.poll(() => lifecycleManager.getGraceCount()).toBe(1);

        await vi.advanceTimersByTimeAsync(30_000);
      } finally {
        vi.useRealTimers();
      }

      await expect
        .poll(async () => {
          const active = await prisma.roomMembership.findMany({
            where: {
              guestId: room.hostId,
              leftAt: null,
              room: { closedAt: null },
            },
          });
          return active.length;
        })
        .toBe(0);

      expect(prisma.roomMembership.update).toHaveBeenCalledWith({
        where: {
          roomId_guestId: {
            roomId: room.id,
            guestId: room.hostId,
          },
        },
        data: {
          leftAt: expect.any(Date),
          isReady: false,
        },
      });
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      lifecycleManager.clearAll();
      consoleErrorSpy.mockRestore();
    }
  });
});
