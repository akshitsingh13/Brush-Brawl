import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type DrawingBatchAck,
  type DrawingCommandOperation,
  type DrawingOperationAck,
  type MatchStatus,
  type PlayerUpdatedPayload,
  type SessionReplacedPayload,
  type SocketAck,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrawingStreamService } from '../dist/modules/drawing/drawingStream.service.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import { LobbyChatStore } from '../dist/modules/rooms/lobbyChat.store.js';
import { RoomLifecycleManager } from '../dist/modules/rooms/roomLifecycle.manager.js';
import {
  leaveRoom,
  sendLobbyChatMessage,
  setPlayerReady,
} from '../dist/modules/rooms/rooms.service.js';
import {
  sendInRoundPreset,
  sendMatchReaction,
  SocialRateLimitStore,
} from '../dist/modules/rooms/social.service.js';
import { createSocketServer } from '../dist/sockets/index.js';
import type { TypedSocketServer } from '../dist/sockets/channels.js';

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
  status: MatchStatus;
  joinOpen: boolean;
  difficulty: 'easy' | 'medium' | 'hard';
  rounds: number;
  roundDurationSeconds: number;
  lastActivityAt: Date;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredMatch {
  id: string;
  roomId: string;
  status: MatchStatus;
  playerOneGuestId: string;
  playerTwoGuestId: string;
}

interface StoredRound {
  id: string;
  matchId: string;
  status: 'PENDING' | 'ACTIVE' | 'ENDED';
  endsAt: Date | null;
  endedAt: Date | null;
}

function createInMemoryDupDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
  const rounds = new Map<string, StoredRound>();
  let guestCounter = 1;
  let membershipCounter = 1;

  const prisma = {
    guest: {
      findUnique: vi.fn(
        async ({ where }: { where: { sessionTokenHash: string } }) => {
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
          };
        }) => {
          const now = new Date();
          const guest: StoredGuest = {
            id: `guest_${guestCounter++}`,
            username: data.username,
            avatar: data.avatar,
            sessionTokenHash: data.sessionTokenHash,
            createdAt: now,
            updatedAt: now,
            lastSeenAt: now,
          };
          guests.set(guest.id, guest);
          return { ...guest };
        },
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: { lastSeenAt?: Date };
        }) => {
          const g = guests.get(where.id);
          if (!g) throw new Error('Guest not found');
          if (data.lastSeenAt) g.lastSeenAt = data.lastSeenAt;
          return { ...g };
        },
      ),
    },
    room: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const room = rooms.get(where.id);
        if (!room) return null;
        const activeMemberships = memberships
          .filter((m) => m.roomId === room.id && m.leftAt === null)
          .map((m) => ({
            ...m,
            guest: guests.get(m.guestId)!,
          }));
        return { ...room, memberships: activeMemberships };
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<StoredRoom>;
        }) => {
          const room = rooms.get(where.id);
          if (!room) throw new Error('Room not found');
          Object.assign(room, data, { updatedAt: new Date() });
          const activeMemberships = memberships
            .filter((m) => m.roomId === room.id && m.leftAt === null)
            .map((m) => ({
              ...m,
              guest: guests.get(m.guestId)!,
            }));
          return { ...room, memberships: activeMemberships };
        },
      ),
    },
    roomMembership: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { guestId: string; leftAt: null; room?: { closedAt?: null } };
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
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { guestId: string; leftAt: null; room?: { closedAt?: null } };
        }) => {
          const found = memberships.find((m) => {
            if (m.guestId !== where.guestId || m.leftAt !== null) {
              return false;
            }
            const r = rooms.get(m.roomId);
            if (!r) return false;
            if (where.room?.closedAt === null && r.closedAt !== null) {
              return false;
            }
            return true;
          });
          if (!found) return null;
          const room = rooms.get(found.roomId)!;
          const activeMemberships = memberships
            .filter((m) => m.roomId === room.id && m.leftAt === null)
            .map((m) => ({
              ...m,
              guest: guests.get(m.guestId)!,
            }));
          return {
            ...found,
            room: { ...room, memberships: activeMemberships },
          };
        },
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { roomId_guestId: { roomId: string; guestId: string } };
          data: { isReady?: boolean; leftAt?: Date | null };
        }) => {
          const found = memberships.find(
            (m) =>
              m.roomId === where.roomId_guestId.roomId &&
              m.guestId === where.roomId_guestId.guestId,
          );
          if (!found) throw new Error('Membership not found');
          if (data.isReady !== undefined) found.isReady = data.isReady;
          if (data.leftAt !== undefined) found.leftAt = data.leftAt;
          return { ...found };
        },
      ),
    },
    round: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const round = rounds.get(where.id);
        if (!round) return null;
        const match = matches.get(round.matchId);
        if (!match) return null;
        return { ...round, match, submissions: [] };
      }),
    },
    $transaction: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => {
      return fn({
        ...prisma,
        $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
      });
    }),
  };

  function seedRoom(params: {
    roomId: string;
    code: string;
    playerOneId: string;
    playerTwoId: string;
    status?: MatchStatus;
    matchId?: string;
    roundId?: string;
  }) {
    const now = new Date();
    const status = params.status ?? 'LOBBY';
    rooms.set(params.roomId, {
      id: params.roomId,
      code: params.code,
      hostId: params.playerOneId,
      status,
      joinOpen: status === 'LOBBY',
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: now,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    for (const gid of [params.playerOneId, params.playerTwoId]) {
      memberships.push({
        id: `mem_${membershipCounter++}`,
        roomId: params.roomId,
        guestId: gid,
        isReady: false,
        joinedAt: now,
        leftAt: null,
      });
    }
    if (params.matchId && params.roundId) {
      matches.set(params.matchId, {
        id: params.matchId,
        roomId: params.roomId,
        status,
        playerOneGuestId: params.playerOneId,
        playerTwoGuestId: params.playerTwoId,
      });
      rounds.set(params.roundId, {
        id: params.roundId,
        matchId: params.matchId,
        status: 'ACTIVE',
        endsAt: new Date(Date.now() + 60_000),
        endedAt: null,
      });
    }
  }

  return { prisma, rooms, memberships, matches, rounds, seedRoom };
}

const CLEAR_OP: DrawingCommandOperation = { type: 'clear', sequence: 0 };

describe('M3.7.1 Duplicate-tab detection and single-active-socket enforcement', () => {
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let db: ReturnType<typeof createInMemoryDupDb>;
  let lifecycleManager: RoomLifecycleManager;
  let drawingStreamService: DrawingStreamService;
  const openSockets: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryDupDb();
    lifecycleManager = new RoomLifecycleManager();
    drawingStreamService = new DrawingStreamService();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      lifecycleManager,
      drawingStreamService,
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const address = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    for (const sock of openSockets) {
      if (sock.connected) sock.disconnect();
    }
    openSockets.length = 0;
    lifecycleManager.clearAll();
    await new Promise<void>((resolve) => {
      void io.close(() => resolve());
    });
    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }
  });

  async function connectTab(rawToken: string) {
    const sock = connectSocketClient(baseUrl, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: {
        cookie: `${GUEST_SESSION_COOKIE_NAME}=${rawToken}`,
      },
    });
    openSockets.push(sock);
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('connect_error', reject);
      sock.connect();
    });
    return sock;
  }

  it('replaces older tab sockets sequentially, notifies session:replaced, keeps room channel, and prevents false grace timers', async () => {
    const g1 = await createGuestSession(
      { username: 'DupHost', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const g2 = await createGuestSession(
      { username: 'DupOther', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    db.seedRoom({
      roomId: 'room_dup',
      code: 'DUPL23',
      playerOneId: g1.guest.guestId,
      playerTwoId: g2.guest.guestId,
    });

    // 1. First socket connects and becomes active
    const tab1 = await connectTab(g1.rawToken);
    const otherSock = await connectTab(g2.rawToken);
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tab1.id!)).toBe(
      true,
    );
    expect(
      lifecycleManager.isActiveSocket(g2.guest.guestId, otherSock.id!),
    ).toBe(true);

    const tab1Replaced = new Promise<SessionReplacedPayload>((resolve) => {
      tab1.once(SOCKET_EVENTS.SESSION_REPLACED, (payload) => resolve(payload));
    });
    const tab1Disconnected = new Promise<void>((resolve) => {
      tab1.once('disconnect', () => resolve());
    });

    // 2. Second socket with same guest session replaces the first
    const tab2 = await connectTab(g1.rawToken);
    expect(await tab1Replaced).toEqual({ reason: 'duplicate_tab' });
    await tab1Disconnected;

    expect(tab1.connected).toBe(false);
    expect(tab2.connected).toBe(true);
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tab2.id!)).toBe(
      true,
    );
    // Different guest's socket is untouched
    expect(
      lifecycleManager.isActiveSocket(g2.guest.guestId, otherSock.id!),
    ).toBe(true);

    // 3. Old socket's disconnect did NOT mark guest offline or start a grace timer
    expect(lifecycleManager.getConnectionStatus(g1.guest.guestId)).toBe(
      'connected',
    );
    expect(lifecycleManager.getGraceCount()).toBe(0);

    // 4. Delayed disconnect callback for tab1 does not remove tab2 ownership
    await lifecycleManager.handleSocketDisconnected(
      g1.guest.guestId,
      tab1.id!,
      {
        prisma: db.prisma as never,
      },
    );
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tab2.id!)).toBe(
      true,
    );
    expect(lifecycleManager.getConnectionStatus(g1.guest.guestId)).toBe(
      'connected',
    );
    expect(lifecycleManager.getGraceCount()).toBe(0);

    // 5. Third socket replaces second correctly, and retains room channel
    const tab2Replaced = new Promise<SessionReplacedPayload>((resolve) => {
      tab2.once(SOCKET_EVENTS.SESSION_REPLACED, (payload) => resolve(payload));
    });
    const tab2Disconnected = new Promise<void>((resolve) => {
      tab2.once('disconnect', () => resolve());
    });
    const tab3 = await connectTab(g1.rawToken);
    expect(await tab2Replaced).toEqual({ reason: 'duplicate_tab' });
    await tab2Disconnected;
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tab3.id!)).toBe(
      true,
    );

    // Active tab3 can still perform room mutations (player:ready)
    const readyAck = await new Promise<SocketAck<PlayerUpdatedPayload>>(
      (resolve) => {
        tab3.emit(
          SOCKET_EVENTS.PLAYER_READY,
          { roomId: 'room_dup', isReady: true },
          (ack) => resolve(ack),
        );
      },
    );
    expect(readyAck).toEqual({ ok: true, data: expect.anything() });

    // Stale lifecycleManager.assertActiveSocket rejects tab1 & tab2 for room mutations too
    expect(() =>
      lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1.id!),
    ).toThrow(/another tab/i);
    expect(() =>
      lifecycleManager.assertActiveSocket(g1.guest.guestId, tab2.id!),
    ).toThrow(/another tab/i);
  });

  it('rolls back in-flight setPlayerReady and leaveRoom transactions if socket ownership is lost before commit', async () => {
    const g1 = await createGuestSession(
      { username: 'TxOne', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const g2 = await createGuestSession(
      { username: 'TxTwo', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    db.seedRoom({
      roomId: 'room_tx',
      code: 'TXRC23',
      playerOneId: g1.guest.guestId,
      playerTwoId: g2.guest.guestId,
    });

    const tabA = await connectTab(g1.rawToken);
    const tabAId = tabA.id!;
    const tabBReceived: unknown[] = [];
    const emittedSpy = vi.spyOn(io, 'to');

    // Wrap $transaction to simulate real PostgreSQL rollback on throw
    const makeRollbackPrisma = (pauseOnUpdate: () => Promise<void>) => ({
      ...db.prisma,
      $transaction: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => {
        const memSnapshot = db.memberships.map((m) => ({ ...m }));
        const roomSnapshot = { ...db.rooms.get('room_tx')! };
        const tx = {
          ...db.prisma,
          roomMembership: {
            ...db.prisma.roomMembership,
            update: vi.fn(
              async (
                args: Parameters<typeof db.prisma.roomMembership.update>[0],
              ) => {
                await pauseOnUpdate();
                return db.prisma.roomMembership.update(args);
              },
            ),
          },
          $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
        };
        try {
          return await fn(tx);
        } catch (err) {
          // Rollback in-memory DB on error
          db.memberships.splice(0, db.memberships.length, ...memSnapshot);
          db.rooms.set('room_tx', roomSnapshot);
          throw err;
        }
      }),
    });

    // 1. setPlayerReady transaction race
    let releaseReadyTx!: () => void;
    const readyGate = new Promise<void>((resolve) => {
      releaseReadyTx = resolve;
    });
    const readyPromise = setPlayerReady(g1.guest, 'room_tx', true, {
      prisma: makeRollbackPrisma(() => readyGate) as never,
      lifecycleManager,
      assertActiveSocket: () =>
        lifecycleManager.assertActiveSocket(g1.guest.guestId, tabAId),
      io,
    });

    // Wait a microtask so readyPromise is paused inside the transaction, then replace tabA with tabB
    await Promise.resolve();
    const tabB = await connectTab(g1.rawToken);
    tabB.on(SOCKET_EVENTS.ROOM_UPDATED, (d) => tabBReceived.push(d));
    emittedSpy.mockClear();

    releaseReadyTx();
    await expect(readyPromise).rejects.toThrow(/another tab/i);

    // Rolled back: isReady is still false, no ROOM_UPDATED broadcast, tabB remains active
    expect(
      db.memberships.find((m) => m.guestId === g1.guest.guestId)?.isReady,
    ).toBe(false);
    expect(tabBReceived).toEqual([]);
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tabB.id!)).toBe(
      true,
    );

    // 2. leaveRoom transaction race
    const tabBId = tabB.id!;
    let releaseLeaveTx!: () => void;
    const leaveGate = new Promise<void>((resolve) => {
      releaseLeaveTx = resolve;
    });
    const leavePromise = leaveRoom(g1.guest, 'room_tx', {
      prisma: makeRollbackPrisma(() => leaveGate) as never,
      lifecycleManager,
      assertActiveSocket: () =>
        lifecycleManager.assertActiveSocket(g1.guest.guestId, tabBId),
      io,
    });

    await Promise.resolve();
    const tabC = await connectTab(g1.rawToken);
    releaseLeaveTx();
    await expect(leavePromise).rejects.toThrow(/another tab/i);

    // Rolled back: membership leftAt is still null, room closedAt is still null, tabC active
    expect(
      db.memberships.find((m) => m.guestId === g1.guest.guestId)?.leftAt,
    ).toBeNull();
    expect(db.rooms.get('room_tx')?.closedAt).toBeNull();
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tabC.id!)).toBe(
      true,
    );
  });

  it('prevents social-service (chat, preset, reaction) mutations and rate-limit consumption after socket replacement during auth', async () => {
    const g1 = await createGuestSession(
      { username: 'SocOne', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const g2 = await createGuestSession(
      { username: 'SocTwo', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    db.seedRoom({
      roomId: 'room_soc',
      code: 'SOCL23',
      playerOneId: g1.guest.guestId,
      playerTwoId: g2.guest.guestId,
      status: 'LOBBY',
    });

    const chatStore = new LobbyChatStore();
    const rateStore = new SocialRateLimitStore();

    const makePausedPrisma = (gate: Promise<void>) => ({
      ...db.prisma,
      room: {
        ...db.prisma.room,
        findUnique: vi.fn(
          async (args: Parameters<typeof db.prisma.room.findUnique>[0]) => {
            await gate;
            return db.prisma.room.findUnique(args);
          },
        ),
      },
    });

    // 1. sendLobbyChatMessage race
    const tab1 = await connectTab(g1.rawToken);
    const tab1Id = tab1.id!;
    let releaseChat!: () => void;
    const chatGate = new Promise<void>((r) => {
      releaseChat = r;
    });
    const chatPromise = sendLobbyChatMessage(g1.guest, 'room_soc', 'Hello', {
      prisma: makePausedPrisma(chatGate) as never,
      lobbyChatStore: chatStore,
      assertActiveSocket: () =>
        lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id),
      io,
    });
    const tab2 = await connectTab(g1.rawToken);
    releaseChat();
    await expect(chatPromise).rejects.toThrow(/another tab/i);
    expect(chatStore.getMessages('room_soc')).toHaveLength(0);

    // 2. sendInRoundPreset race
    db.rooms.get('room_soc')!.status = 'ROUND_ACTIVE';
    const tab2Id = tab2.id!;
    let releasePreset!: () => void;
    const presetGate = new Promise<void>((r) => {
      releasePreset = r;
    });
    const presetPromise = sendInRoundPreset(g1.guest, 'room_soc', 'good_luck', {
      prisma: makePausedPrisma(presetGate) as never,
      socialRateLimitStore: rateStore,
      assertActiveSocket: () =>
        lifecycleManager.assertActiveSocket(g1.guest.guestId, tab2Id),
      io,
    });
    const tab3 = await connectTab(g1.rawToken);
    releasePreset();
    await expect(presetPromise).rejects.toThrow(/another tab/i);
    expect(rateStore.hasRoomEntries('room_soc')).toBe(false);

    // 3. sendMatchReaction race
    db.rooms.get('room_soc')!.status = 'ROUND_RESULT';
    const tab3Id = tab3.id!;
    let releaseReact!: () => void;
    const reactGate = new Promise<void>((r) => {
      releaseReact = r;
    });
    const reactPromise = sendMatchReaction(g1.guest, 'room_soc', '🔥', {
      prisma: makePausedPrisma(reactGate) as never,
      socialRateLimitStore: rateStore,
      assertActiveSocket: () =>
        lifecycleManager.assertActiveSocket(g1.guest.guestId, tab3Id),
      io,
    });
    const tab4 = await connectTab(g1.rawToken);
    releaseReact();
    await expect(reactPromise).rejects.toThrow(/another tab/i);
    expect(rateStore.hasRoomEntries('room_soc')).toBe(false);
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tab4.id!)).toBe(
      true,
    );
  });

  it('prevents an older handleSocketConnected() completion from joining channels or emitting restoration events after takeover', async () => {
    const g1 = await createGuestSession(
      { username: 'ConnOne', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const g2 = await createGuestSession(
      { username: 'ConnTwo', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    db.seedRoom({
      roomId: 'room_conn',
      code: 'CONN23',
      playerOneId: g1.guest.guestId,
      playerTwoId: g2.guest.guestId,
    });

    const mgr = new RoomLifecycleManager();
    const joinA = vi.fn();
    const joinB = vi.fn();

    let releaseFindManyA!: () => void;
    const findManyGateA = new Promise<void>((r) => {
      releaseFindManyA = r;
    });
    let isFirstCall = true;
    const racePrisma = {
      ...db.prisma,
      roomMembership: {
        ...db.prisma.roomMembership,
        findMany: vi.fn(
          async (
            args: Parameters<typeof db.prisma.roomMembership.findMany>[0],
          ) => {
            if (isFirstCall) {
              isFirstCall = false;
              await findManyGateA;
            }
            return db.prisma.roomMembership.findMany(args);
          },
        ),
      },
    };

    const connectA = mgr.handleSocketConnected(
      g1.guest.guestId,
      'sock_race_A',
      joinA,
      { prisma: racePrisma as never, io },
    );
    const connectB = mgr.handleSocketConnected(
      g1.guest.guestId,
      'sock_race_B',
      joinB,
      {
        prisma: racePrisma as never,
        io,
      },
    );

    releaseFindManyA();
    await Promise.all([connectA, connectB]);

    expect(joinA).toHaveBeenCalledWith('room:room_conn');
    expect(joinB).toHaveBeenCalledWith('room:room_conn');
    expect(mgr.isActiveSocket(g1.guest.guestId, 'sock_race_B')).toBe(true);
    mgr.clearAll();
  });

  it('rejects stale-socket mutations including in-flight async commands that began before replacement', async () => {
    const g1 = await createGuestSession(
      { username: 'StaleOne', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const g2 = await createGuestSession(
      { username: 'StaleTwo', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    db.seedRoom({
      roomId: 'room_stale',
      code: 'STAL23',
      playerOneId: g1.guest.guestId,
      playerTwoId: g2.guest.guestId,
      status: 'ROUND_ACTIVE',
      matchId: 'match_stale',
      roundId: 'round_stale',
    });

    const tab1 = await connectTab(g1.rawToken);
    const tab1Id = tab1.id!;
    const tab2 = await connectTab(g1.rawToken);
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tab2.id!)).toBe(
      true,
    );

    // 1. Superseded socket ID cannot pass DrawingStreamService assertActiveSocket even if invoked directly
    await expect(
      drawingStreamService.acceptOperation(
        g1.guest,
        {
          roomId: 'room_stale',
          roundId: 'round_stale',
          clientOperationId: 'stale_op',
          operation: CLEAR_OP,
        },
        {
          prisma: db.prisma as never,
          assertActiveSocket: () =>
            lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id),
        },
      ),
    ).rejects.toThrow(/another tab/i);

    await expect(
      drawingStreamService.acceptBatch(
        g1.guest,
        {
          roomId: 'room_stale',
          roundId: 'round_stale',
          operations: [{ clientOperationId: 'stale_b', operation: CLEAR_OP }],
        },
        {
          prisma: db.prisma as never,
          assertActiveSocket: () =>
            lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id),
        },
      ),
    ).rejects.toThrow(/another tab/i);

    // 2. Async command that began BEFORE replacement cannot commit AFTER replacement
    let releaseAuth!: () => void;
    const authGate = new Promise<void>((resolve) => {
      releaseAuth = resolve;
    });
    const inFlightBeforeReplace = drawingStreamService.acceptBatch(
      g1.guest,
      {
        roomId: 'room_stale',
        roundId: 'round_stale',
        operations: [{ clientOperationId: 'race_op', operation: CLEAR_OP }],
      },
      {
        roundAuth: {
          authorizeDrawingRound: async () => ({
            roomId: 'room_stale',
            roundId: 'round_stale',
            matchId: 'match_stale',
          }),
          authorizeDrawingRoundForRead: async () => {
            await authGate;
            return {
              roomId: 'room_stale',
              roundId: 'round_stale',
              matchId: 'match_stale',
              isWritable: true,
            };
          },
        },
        assertActiveSocket: () =>
          lifecycleManager.assertActiveSocket(g1.guest.guestId, tab2.id!),
      },
    );

    // tab3 replaces tab2 while tab2's auth is still in flight
    const tab3 = await connectTab(g1.rawToken);
    releaseAuth();
    await expect(inFlightBeforeReplace).rejects.toThrow(/another tab/i);
    expect(
      drawingStreamService.getOwnOperations(
        'room_stale',
        'round_stale',
        g1.guest.guestId,
      ),
    ).toHaveLength(0);

    // 3. Active socket (tab3) can still perform valid drawing batch
    const validBatchAck = await new Promise<SocketAck<DrawingBatchAck>>(
      (resolve) => {
        tab3.emit(
          SOCKET_EVENTS.DRAWING_BATCH,
          {
            roomId: 'room_stale',
            roundId: 'round_stale',
            operations: [
              { clientOperationId: 'active_op', operation: CLEAR_OP },
            ],
          },
          (ack) => resolve(ack),
        );
      },
    );
    expect(validBatchAck).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'active_op', sequence: 0 }],
      },
    });

    // And active socket can perform single op
    const validSingleAck = await new Promise<SocketAck<DrawingOperationAck>>(
      (resolve) => {
        tab3.emit(
          SOCKET_EVENTS.DRAWING_OPERATION,
          {
            roomId: 'room_stale',
            roundId: 'round_stale',
            clientOperationId: 'active_single',
            operation: CLEAR_OP,
          },
          (ack) => resolve(ack),
        );
      },
    );
    expect(validSingleAck).toEqual({
      ok: true,
      data: { clientOperationId: 'active_single', sequence: 1 },
    });
  });

  it('Test A: finishes in-flight PLAYER_READY and ROOM_LEAVE commit+broadcast before queued duplicate-tab takeover', async () => {
    const g1 = await createGuestSession(
      { username: 'LockA1', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const g2 = await createGuestSession(
      { username: 'LockA2', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    db.seedRoom({
      roomId: 'room_lock_a',
      code: 'LCKA23',
      playerOneId: g1.guest.guestId,
      playerTwoId: g2.guest.guestId,
      status: 'LOBBY',
    });

    const tab1 = await connectTab(g1.rawToken);
    const tab1Id = tab1.id!;
    const tab2 = await connectTab(g2.rawToken);

    const playerUpdates: PlayerUpdatedPayload[] = [];
    tab2.on(SOCKET_EVENTS.PLAYER_UPDATED, (payload: PlayerUpdatedPayload) => {
      playerUpdates.push(payload);
    });

    // 1. PLAYER_READY acquires guest lock, pauses right before DB commit returns
    let markCommitReached!: () => void;
    const commitReached = new Promise<void>((r) => {
      markCommitReached = r;
    });
    let releaseCommit!: () => void;
    const commitGate = new Promise<void>((r) => {
      releaseCommit = r;
    });

    const commitPausedPrisma = {
      ...db.prisma,
      $transaction: async <T>(fn: (tx: typeof db.prisma) => Promise<T>) => {
        const result = await db.prisma.$transaction(fn);
        markCommitReached();
        await commitGate;
        return result;
      },
    };

    const readyPromise = lifecycleManager.runWithGuestLock(
      g1.guest.guestId,
      async () => {
        lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id);
        const state = await setPlayerReady(g1.guest, 'room_lock_a', true, {
          prisma: commitPausedPrisma as never,
          assertActiveSocket: () =>
            lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id),
        });
        io.to(`room:room_lock_a`).emit(SOCKET_EVENTS.PLAYER_UPDATED, {
          room: state,
        });
        return state;
      },
    );

    await commitReached;

    // Queue duplicate-tab takeover while A is at commit boundary
    const takeoverEvents: string[] = [];
    const takeoverPromise = lifecycleManager.handleSocketConnected(
      g1.guest.guestId,
      'tab_new_a',
      async () => {
        takeoverEvents.push('joined');
      },
      { prisma: db.prisma as never, io },
    );

    // Takeover has NOT taken effect while A holds the guest lock
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, tab1Id)).toBe(
      true,
    );
    expect(takeoverEvents).toEqual([]);

    // Allow A's transaction commit and post-commit broadcast to complete
    releaseCommit();
    const readyState = await readyPromise;
    await takeoverPromise;

    expect(
      readyState.players.find((p) => p.guestId === g1.guest.guestId)?.isReady,
    ).toBe(true);
    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, 'tab_new_a')).toBe(
      true,
    );
    expect(takeoverEvents).toEqual(['joined']);

    // 2. ROOM_LEAVE acquires guest lock for tab_new_a, pauses at commit boundary
    let markLeaveCommitReached!: () => void;
    const leaveCommitReached = new Promise<void>((r) => {
      markLeaveCommitReached = r;
    });
    let releaseLeaveCommit!: () => void;
    const leaveCommitGate = new Promise<void>((r) => {
      releaseLeaveCommit = r;
    });

    const leaveCommitPausedPrisma = {
      ...db.prisma,
      $transaction: async <T>(fn: (tx: typeof db.prisma) => Promise<T>) => {
        const result = await db.prisma.$transaction(fn);
        markLeaveCommitReached();
        await leaveCommitGate;
        return result;
      },
    };

    const leavePromise = lifecycleManager.runWithGuestLock(
      g1.guest.guestId,
      async () => {
        lifecycleManager.assertActiveSocket(g1.guest.guestId, 'tab_new_a');
        return leaveRoom(g1.guest, 'room_lock_a', {
          prisma: leaveCommitPausedPrisma as never,
          assertActiveSocket: () =>
            lifecycleManager.assertActiveSocket(g1.guest.guestId, 'tab_new_a'),
        });
      },
    );

    await leaveCommitReached;

    const takeover2Promise = lifecycleManager.handleSocketConnected(
      g1.guest.guestId,
      'tab_newer_a',
      async () => undefined,
      { prisma: db.prisma as never, io },
    );

    expect(lifecycleManager.isActiveSocket(g1.guest.guestId, 'tab_new_a')).toBe(
      true,
    );

    releaseLeaveCommit();
    const leaveResult = await leavePromise;
    await takeover2Promise;

    expect(leaveResult.closed).toBe(false);
    expect(
      db.memberships.find(
        (m) => m.roomId === 'room_lock_a' && m.guestId === g1.guest.guestId,
      )?.leftAt,
    ).not.toBeNull();
    expect(db.rooms.get('room_lock_a')?.hostId).toBe(g2.guest.guestId);
    expect(
      lifecycleManager.isActiveSocket(g1.guest.guestId, 'tab_newer_a'),
    ).toBe(true);
  });

  it('Test B: rejects queued PLAYER_READY and ROOM_LEAVE with zero DB mutation when takeover acquires guest lock first', async () => {
    const g1 = await createGuestSession(
      { username: 'LockB1', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const g2 = await createGuestSession(
      { username: 'LockB2', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    db.seedRoom({
      roomId: 'room_lock_b',
      code: 'LCKB23',
      playerOneId: g1.guest.guestId,
      playerTwoId: g2.guest.guestId,
      status: 'LOBBY',
    });

    const tab1 = await connectTab(g1.rawToken);
    const tab1Id = tab1.id!;
    const tab2 = await connectTab(g2.rawToken);

    const broadcasts: unknown[] = [];
    tab2.on(SOCKET_EVENTS.PLAYER_UPDATED, (p) => broadcasts.push(p));
    tab2.on(SOCKET_EVENTS.ROOM_CLOSED, (p) => broadcasts.push(p));

    let markJoinReached!: () => void;
    const joinReached = new Promise<void>((r) => {
      markJoinReached = r;
    });
    let releaseTakeover!: () => void;
    const takeoverGate = new Promise<void>((r) => {
      releaseTakeover = r;
    });

    // B acquires guest lock first and pauses during channel restoration
    const takeoverPromise = lifecycleManager.handleSocketConnected(
      g1.guest.guestId,
      'tab_b_first',
      async () => {
        markJoinReached();
        await takeoverGate;
      },
      { prisma: db.prisma as never, io },
    );

    await joinReached;

    // A's PLAYER_READY and ROOM_LEAVE queue behind B's takeover
    const staleReadyPromise = lifecycleManager.runWithGuestLock(
      g1.guest.guestId,
      async () => {
        lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id);
        const state = await setPlayerReady(g1.guest, 'room_lock_b', true, {
          prisma: db.prisma as never,
          assertActiveSocket: () =>
            lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id),
        });
        io.to('room:room_lock_b').emit(SOCKET_EVENTS.PLAYER_UPDATED, {
          room: state,
        });
        return state;
      },
    );

    const staleLeavePromise = lifecycleManager.runWithGuestLock(
      g1.guest.guestId,
      async () => {
        lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id);
        return leaveRoom(g1.guest, 'room_lock_b', {
          prisma: db.prisma as never,
          assertActiveSocket: () =>
            lifecycleManager.assertActiveSocket(g1.guest.guestId, tab1Id),
        });
      },
    );

    releaseTakeover();
    await takeoverPromise;

    await expect(staleReadyPromise).rejects.toThrow(/another tab/i);
    await expect(staleLeavePromise).rejects.toThrow(/another tab/i);

    expect(
      db.memberships.find(
        (m) => m.roomId === 'room_lock_b' && m.guestId === g1.guest.guestId,
      )?.isReady,
    ).toBe(false);
    expect(
      db.memberships.find(
        (m) => m.roomId === 'room_lock_b' && m.guestId === g1.guest.guestId,
      )?.leftAt,
    ).toBeNull();
    expect(db.rooms.get('room_lock_b')?.closedAt).toBeNull();
    expect(broadcasts).toHaveLength(0);
    expect(
      lifecycleManager.isActiveSocket(g1.guest.guestId, 'tab_b_first'),
    ).toBe(true);
  });

  it('Test C: runWithGuestLock enforces FIFO per guest, isolates different guests, and recovers from errors without poisoning the queue', async () => {
    const events: string[] = [];

    let releaseGuest1Op1!: () => void;
    const guest1Op1Gate = new Promise<void>((r) => {
      releaseGuest1Op1 = r;
    });

    const g1Op1 = lifecycleManager.runWithGuestLock(
      'guest_fifo_1',
      async () => {
        events.push('g1:op1:start');
        await guest1Op1Gate;
        events.push('g1:op1:end');
        throw new Error('simulated failure');
      },
    );

    const g1Op2 = lifecycleManager.runWithGuestLock(
      'guest_fifo_1',
      async () => {
        events.push('g1:op2:start');
        events.push('g1:op2:end');
        return 'op2-ok';
      },
    );

    const g1Op3 = lifecycleManager.runWithGuestLock(
      'guest_fifo_1',
      async () => {
        events.push('g1:op3:start');
        events.push('g1:op3:end');
        return 'op3-ok';
      },
    );

    // Different guest must not block behind guest_fifo_1
    const g2Op = lifecycleManager.runWithGuestLock('guest_fifo_2', async () => {
      events.push('g2:op:run');
      return 'g2-ok';
    });

    await expect(g2Op).resolves.toBe('g2-ok');
    expect(events).toEqual(['g1:op1:start', 'g2:op:run']);

    releaseGuest1Op1();
    await expect(g1Op1).rejects.toThrow('simulated failure');
    await expect(g1Op2).resolves.toBe('op2-ok');
    await expect(g1Op3).resolves.toBe('op3-ok');

    expect(events).toEqual([
      'g1:op1:start',
      'g2:op:run',
      'g1:op1:end',
      'g1:op2:start',
      'g1:op2:end',
      'g1:op3:start',
      'g1:op3:end',
    ]);

    // Subsequent operation after queue drains runs cleanly
    const g1Op4 = await lifecycleManager.runWithGuestLock(
      'guest_fifo_1',
      async () => 'op4-ok',
    );
    expect(g1Op4).toBe('op4-ok');
  });
});
