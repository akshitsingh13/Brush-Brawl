import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SOCKET_EVENTS } from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  GUEST_SESSION_TTL_MS,
} from '../dist/modules/guest/guest.tokens.js';
import {
  authorizeRoomChannelJoin,
  authorizeRoomMember,
} from '../dist/modules/rooms/room.authorization.js';
import {
  createSocketServer,
  guestChannel,
  roomChannel,
} from '../dist/sockets/index.js';
import type { TypedSocketServer } from '../src/sockets/channels.js';
import type { CreateSocketServerOptions } from '../src/sockets/index.js';

interface StoredGuest {
  id: string;
  username: string;
  avatar: string;
  sessionTokenHash: string;
  createdAt: Date;
  updatedAt: Date;
  lastSeenAt: Date;
}

interface StoredMembership {
  id: string;
  roomId: string;
  guestId: string;
  isReady: boolean;
  joinedAt: Date;
  leftAt: Date | null;
}

interface StoredRoom {
  id: string;
  code: string;
  hostId: string;
  status: 'LOBBY' | 'ROUND_ACTIVE' | 'MATCH_COMPLETED';
  joinOpen: boolean;
  difficulty: 'easy' | 'medium' | 'hard';
  rounds: number;
  roundDurationSeconds: number;
  lastActivityAt: Date;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function createInMemorySocketAuthDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  let guestCounter = 1;
  let membershipCounter = 1;
  let failGuestLookup = false;

  const prisma = {
    guest: {
      findUnique: vi.fn(
        async ({ where }: { where: { sessionTokenHash: string } }) => {
          if (failGuestLookup) {
            throw new Error('ECONNREFUSED: postgres connection lost');
          }
          for (const g of guests.values()) {
            if (g.sessionTokenHash === where.sessionTokenHash) {
              return { ...g };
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
            id: `guest_${guestCounter++}`,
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
          if (!existing) throw new Error('Guest not found');
          const updated = { ...existing, lastSeenAt: data.lastSeenAt };
          guests.set(existing.id, updated);
          return { ...updated };
        },
      ),
    },
    room: {
      findUnique: vi.fn(
        async ({
          where,
          include,
        }: {
          where: { id?: string; code?: string };
          include?: { memberships?: { where?: { leftAt?: null } } | boolean };
        }) => {
          let found: StoredRoom | null = null;
          for (const room of rooms.values()) {
            if (where.id && room.id === where.id) {
              found = room;
              break;
            }
            if (where.code && room.code === where.code && !room.closedAt) {
              found = room;
              break;
            }
          }
          if (!found) return null;

          const activeMemberships = memberships
            .filter(
              (m) =>
                m.roomId === found!.id &&
                (typeof include?.memberships === 'object' &&
                include.memberships.where?.leftAt === null
                  ? m.leftAt === null
                  : true),
            )
            .map((m) => ({
              ...m,
              guest: guests.get(m.guestId)!,
            }));

          return {
            ...found,
            memberships: activeMemberships,
          };
        },
      ),
    },
    roomMembership: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            guestId: string;
            leftAt: null;
            room?: { closedAt?: null };
          };
        }) => {
          return memberships
            .filter((m) => {
              if (m.guestId !== where.guestId || m.leftAt !== null) {
                return false;
              }
              const r = rooms.get(m.roomId);
              if (!r) return false;
              if (where.room?.closedAt === null && r.closedAt !== null) {
                return false;
              }
              return true;
            })
            .map((m) => ({
              roomId: m.roomId,
              room: { status: rooms.get(m.roomId)!.status },
            }));
        },
      ),
    },
    $transaction: vi.fn(),
  };

  function seedRoom(params: {
    id: string;
    code: string;
    hostId: string;
    memberIds: string[];
    status?: StoredRoom['status'];
    closedAt?: Date | null;
  }) {
    const now = new Date();
    const room: StoredRoom = {
      id: params.id,
      code: params.code,
      hostId: params.hostId,
      status: params.status ?? 'LOBBY',
      joinOpen: true,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: now,
      closedAt: params.closedAt ?? null,
      createdAt: now,
      updatedAt: now,
    };
    rooms.set(room.id, room);
    for (const gid of params.memberIds) {
      memberships.push({
        id: `mem_${membershipCounter++}`,
        roomId: room.id,
        guestId: gid,
        isReady: false,
        joinedAt: now,
        leftAt: null,
      });
    }
    return room;
  }

  function revokeMembership(roomId: string, guestId: string) {
    for (const m of memberships) {
      if (m.roomId === roomId && m.guestId === guestId && m.leftAt === null) {
        m.leftAt = new Date();
      }
    }
  }

  return {
    prisma,
    guests,
    rooms,
    memberships,
    seedRoom,
    revokeMembership,
    setFailGuestLookup(value: boolean) {
      failGuestLookup = value;
    },
  };
}

describe('M3.2 Socket authentication and room authorization', () => {
  let activeHttpServer: HttpServer | null = null;
  let activeIo: TypedSocketServer | null = null;
  const activeClients: Socket[] = [];
  let db: ReturnType<typeof createInMemorySocketAuthDb>;

  beforeEach(() => {
    db = createInMemorySocketAuthDb();
  });

  afterEach(async () => {
    while (activeClients.length > 0) {
      activeClients.pop()?.disconnect();
    }
    const io = activeIo;
    const httpServer = activeHttpServer;
    activeIo = null;
    activeHttpServer = null;
    if (io) {
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
    if (httpServer && httpServer.listening) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  async function startSocketServer() {
    const httpServer = createServer();
    const io = createSocketServer(httpServer, {
      prisma: db.prisma as unknown as CreateSocketServerOptions['prisma'],
    });
    activeHttpServer = httpServer;
    activeIo = io;
    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const { port } = httpServer.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${port}`, io };
  }

  function connectWithCookie(
    baseUrl: string,
    cookie?: string,
    authPayload?: Record<string, unknown>,
  ): Socket {
    const client = connectSocketClient(baseUrl, {
      autoConnect: false,
      reconnection: false,
      auth: authPayload,
      extraHeaders: cookie ? { cookie } : undefined,
    });
    activeClients.push(client);
    return client;
  }

  it('rejects missing, invalid, expired, and failing DB session lookups, and ignores client-supplied guestId', async () => {
    const hostSession = await createGuestSession(
      { username: 'Host_1', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const expiredSession = await createGuestSession(
      { username: 'Expired_1', avatar: 'pencil' },
      undefined,
      {
        prisma: db.prisma as never,
        now: new Date(Date.now() - GUEST_SESSION_TTL_MS - 60_000),
      },
    );

    const { baseUrl, io } = await startSocketServer();

    // 1. Missing session cookie
    const noCookie = connectWithCookie(baseUrl);
    const noCookieErr = await new Promise<Error>((resolve) => {
      noCookie.on('connect_error', resolve);
      noCookie.connect();
    });
    expect(noCookieErr.message).toBe('UNAUTHORIZED');

    // 2. Invalid token
    const badToken = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=invalid-token`,
    );
    const badTokenErr = await new Promise<Error>((resolve) => {
      badToken.on('connect_error', resolve);
      badToken.connect();
    });
    expect(badTokenErr.message).toBe('UNAUTHORIZED');

    // 3. Expired session
    const expiredClient = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${expiredSession.rawToken}`,
    );
    const expiredErr = await new Promise<Error>((resolve) => {
      expiredClient.on('connect_error', resolve);
      expiredClient.connect();
    });
    expect(expiredErr.message).toBe('UNAUTHORIZED');

    // 4. Database lookup failure returns safe INTERNAL_ERROR without leaking DB details
    db.setFailGuestLookup(true);
    const dbFailClient = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${hostSession.rawToken}`,
    );
    const dbFailErr = await new Promise<Error>((resolve) => {
      dbFailClient.on('connect_error', resolve);
      dbFailClient.connect();
    });
    expect(dbFailErr.message).toBe('INTERNAL_ERROR');
    expect(dbFailErr.message).not.toContain('postgres');
    db.setFailGuestLookup(false);

    // 5. Valid session connects and ignores client-supplied guestId in auth
    const validClient = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${hostSession.rawToken}`,
      { guestId: 'spoofed_admin_id' },
    );
    await new Promise<void>((resolve, reject) => {
      validClient.on('connect', resolve);
      validClient.on('connect_error', reject);
      validClient.connect();
    });
    const serverSockets = await io.fetchSockets();
    expect(serverSockets).toHaveLength(1);
    expect(serverSockets[0]!.data.guest.guestId).toBe(
      hostSession.guest.guestId,
    );
  });

  it('enforces room membership, host-only permissions, removed members, closed rooms, and room states', async () => {
    const host = (
      await createGuestSession(
        { username: 'Host_One', avatar: 'brush' },
        undefined,
        { prisma: db.prisma as never },
      )
    ).guest;
    const member = (
      await createGuestSession(
        { username: 'Member_Two', avatar: 'pencil' },
        undefined,
        { prisma: db.prisma as never },
      )
    ).guest;
    const outsider = (
      await createGuestSession(
        { username: 'Outsider_3', avatar: 'spark' },
        undefined,
        { prisma: db.prisma as never },
      )
    ).guest;
    const otherRoomMember = (
      await createGuestSession(
        { username: 'OtherRoom_4', avatar: 'easel' },
        undefined,
        { prisma: db.prisma as never },
      )
    ).guest;

    db.seedRoom({
      id: 'room_alpha',
      code: 'ABCD23',
      hostId: host.guestId,
      memberIds: [host.guestId, member.guestId],
    });
    db.seedRoom({
      id: 'room_beta',
      code: 'EFGH45',
      hostId: otherRoomMember.guestId,
      memberIds: [otherRoomMember.guestId],
    });
    db.seedRoom({
      id: 'room_closed',
      code: 'JKLM67',
      hostId: host.guestId,
      memberIds: [host.guestId],
      closedAt: new Date(),
    });

    // Approved member succeeds; host succeeds for requireHost
    const memberAuth = await authorizeRoomMember(
      db.prisma as never,
      member,
      'room_alpha',
    );
    expect(memberAuth.isHost).toBe(false);

    const hostAuth = await authorizeRoomMember(
      db.prisma as never,
      host,
      'room_alpha',
      { requireHost: true, allowedStatuses: ['LOBBY'] },
    );
    expect(hostAuth.isHost).toBe(true);

    // Non-host rejected on host-only operation
    await expect(
      authorizeRoomMember(db.prisma as never, member, 'room_alpha', {
        requireHost: true,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // Unapproved join requester / outsider rejected
    await expect(
      authorizeRoomChannelJoin(db.prisma as never, outsider, 'room_alpha'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // Member of another room rejected
    await expect(
      authorizeRoomMember(db.prisma as never, otherRoomMember, 'room_alpha'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // Closed room rejected
    await expect(
      authorizeRoomMember(db.prisma as never, host, 'room_closed'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });

    // Wrong room status rejected
    await expect(
      authorizeRoomMember(db.prisma as never, host, 'room_alpha', {
        allowedStatuses: ['ROUND_ACTIVE'],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });

    // Removed member loses access immediately on re-check
    db.revokeMembership('room_alpha', member.guestId);
    await expect(
      authorizeRoomMember(db.prisma as never, member, 'room_alpha'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
  });

  it('protects registered socket events against invalid payloads, unauthorized rooms, and revoked membership', async () => {
    const hostSession = await createGuestSession(
      { username: 'Host_Chat', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const memberSession = await createGuestSession(
      { username: 'Member_Chat', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    const outsiderSession = await createGuestSession(
      { username: 'Outsider_Chat', avatar: 'spark' },
      undefined,
      { prisma: db.prisma as never },
    );

    db.seedRoom({
      id: 'room_live',
      code: 'PQRS89',
      hostId: hostSession.guest.guestId,
      memberIds: [hostSession.guest.guestId, memberSession.guest.guestId],
    });

    const { baseUrl } = await startSocketServer();

    const hostSocket = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${hostSession.rawToken}`,
    );
    const memberSocket = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${memberSession.rawToken}`,
    );
    const outsiderSocket = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${outsiderSession.rawToken}`,
    );

    await Promise.all([
      new Promise<void>((res, rej) => {
        hostSocket.on('connect', res);
        hostSocket.on('connect_error', rej);
        hostSocket.connect();
      }),
      new Promise<void>((res, rej) => {
        memberSocket.on('connect', res);
        memberSocket.on('connect_error', rej);
        memberSocket.connect();
      }),
      new Promise<void>((res, rej) => {
        outsiderSocket.on('connect', res);
        outsiderSocket.on('connect_error', rej);
        outsiderSocket.connect();
      }),
    ]);

    const receivedByHost: unknown[] = [];
    const receivedByOutsider: unknown[] = [];
    hostSocket.on(SOCKET_EVENTS.CHAT_MESSAGE, (msg) =>
      receivedByHost.push(msg),
    );
    outsiderSocket.on(SOCKET_EVENTS.CHAT_MESSAGE, (msg) =>
      receivedByOutsider.push(msg),
    );

    // 1. Invalid payload rejected by Zod without invoking room chat
    const invalidAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      memberSocket.emit(
        SOCKET_EVENTS.CHAT_SEND,
        { roomId: 'room_live', text: '   ' },
        resolve,
      );
    });
    expect(invalidAck.ok).toBe(false);
    expect(invalidAck.error?.code).toBe('VALIDATION_ERROR');

    // 2. Outsider rejected by room authorization (does not broadcast)
    const outsiderAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      outsiderSocket.emit(
        SOCKET_EVENTS.CHAT_SEND,
        { roomId: 'room_live', text: 'Sneak in' },
        resolve,
      );
    });
    expect(outsiderAck.ok).toBe(false);
    expect(outsiderAck.error?.code).toBe('FORBIDDEN');
    expect(receivedByHost).toHaveLength(0);

    // 3. Authorized active member succeeds and broadcasts to room
    const memberAck = await new Promise<{ ok: boolean }>((resolve) => {
      memberSocket.emit(
        SOCKET_EVENTS.CHAT_SEND,
        { roomId: 'room_live', text: 'Ready to draw!' },
        resolve,
      );
    });
    expect(memberAck.ok).toBe(true);
    expect(receivedByHost).toHaveLength(1);
    expect(receivedByOutsider).toHaveLength(0);

    // 4. Revoked member loses access on subsequent command
    db.revokeMembership('room_live', memberSession.guest.guestId);
    const revokedAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      memberSocket.emit(
        SOCKET_EVENTS.CHAT_SEND,
        { roomId: 'room_live', text: 'Still here?' },
        resolve,
      );
    });
    expect(revokedAck.ok).toBe(false);
    expect(revokedAck.error?.code).toBe('FORBIDDEN');
    expect(receivedByHost).toHaveLength(1);
  });

  it('joins authorized room and guest channels on connect and excludes outsiders, closed rooms, and revoked members on reconnect', async () => {
    const memberSession = await createGuestSession(
      { username: 'Chan_Member', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const outsiderSession = await createGuestSession(
      { username: 'Chan_Outsider', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );

    db.seedRoom({
      id: 'room_open',
      code: 'ABCD23',
      hostId: memberSession.guest.guestId,
      memberIds: [memberSession.guest.guestId],
    });
    db.seedRoom({
      id: 'room_closed',
      code: 'EFGH45',
      hostId: memberSession.guest.guestId,
      memberIds: [memberSession.guest.guestId],
      closedAt: new Date(),
    });

    const { baseUrl, io } = await startSocketServer();

    const memberSocket = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${memberSession.rawToken}`,
    );
    const outsiderSocket = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${outsiderSession.rawToken}`,
    );

    await Promise.all([
      new Promise<void>((res, rej) => {
        memberSocket.on('connect', res);
        memberSocket.on('connect_error', rej);
        memberSocket.connect();
      }),
      new Promise<void>((res, rej) => {
        outsiderSocket.on('connect', res);
        outsiderSocket.on('connect_error', rej);
        outsiderSocket.connect();
      }),
    ]);

    // 1. Active member joins room:<roomId> and own guest:<guestId> channel
    // 2. Outsider does NOT join room:<roomId>, but joins own guest:<guestId> channel
    // 4. Closed room channel is NOT joined even though membership record exists
    const openRoomSockets = await io
      .in(roomChannel('room_open'))
      .fetchSockets();
    const closedRoomSockets = await io
      .in(roomChannel('room_closed'))
      .fetchSockets();
    const memberGuestSockets = await io
      .in(guestChannel(memberSession.guest.guestId))
      .fetchSockets();
    const outsiderGuestSockets = await io
      .in(guestChannel(outsiderSession.guest.guestId))
      .fetchSockets();

    expect(openRoomSockets.map((s) => s.data.guest.guestId)).toEqual([
      memberSession.guest.guestId,
    ]);
    expect(closedRoomSockets).toHaveLength(0);
    expect(memberGuestSockets).toHaveLength(1);
    expect(outsiderGuestSockets).toHaveLength(1);

    // 3. Revoke membership, disconnect, and reconnect -> does NOT regain room:<roomId> access,
    // 5. Still joins their own guest:<guestId> channel
    db.revokeMembership('room_open', memberSession.guest.guestId);
    memberSocket.disconnect();
    await expect
      .poll(
        async () =>
          (
            await io
              .in(guestChannel(memberSession.guest.guestId))
              .fetchSockets()
          ).length,
      )
      .toBe(0);

    const reconnectedMember = connectWithCookie(
      baseUrl,
      `${GUEST_SESSION_COOKIE_NAME}=${memberSession.rawToken}`,
    );
    await new Promise<void>((res, rej) => {
      reconnectedMember.on('connect', res);
      reconnectedMember.on('connect_error', rej);
      reconnectedMember.connect();
    });

    const openRoomAfterRevoke = await io
      .in(roomChannel('room_open'))
      .fetchSockets();
    const memberGuestAfterRevoke = await io
      .in(guestChannel(memberSession.guest.guestId))
      .fetchSockets();

    expect(openRoomAfterRevoke).toHaveLength(0);
    expect(memberGuestAfterRevoke).toHaveLength(1);
  });
});
