import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type GameCountdownPayload,
  type MatchStatus,
  type RoomState,
  type SocketAck,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import {
  COUNTDOWN_DURATION_MS,
  MatchCountdownService,
} from '../dist/modules/match/matchCountdown.service.js';
import { setPlayerReady } from '../dist/modules/rooms/rooms.service.js';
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
  currentRoundNumber: number;
  playerOneGuestId: string;
  playerTwoGuestId: string;
  playerOneScore: number;
  playerTwoScore: number;
  startedAt: Date | null;
  createdAt: Date;
}

function createInMemoryCountdownDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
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
          data: Partial<StoredGuest>;
        }) => {
          const existing = guests.get(where.id)!;
          const updated = { ...existing, ...data };
          guests.set(where.id, updated);
          return { ...updated };
        },
      ),
    },
    room: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const room = rooms.get(where.id);
        if (!room) {
          return null;
        }
        const activeMemberships = memberships
          .filter((m) => m.roomId === room.id && m.leftAt === null)
          .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
          .map((m) => ({
            ...m,
            guest: guests.get(m.guestId)!,
          }));
        return {
          ...room,
          memberships: activeMemberships,
        };
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<StoredRoom>;
        }) => {
          const existing = rooms.get(where.id)!;
          const updated = { ...existing, ...data, updatedAt: new Date() };
          rooms.set(where.id, updated);
          const activeMemberships = memberships
            .filter((m) => m.roomId === updated.id && m.leftAt === null)
            .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
            .map((m) => ({
              ...m,
              guest: guests.get(m.guestId)!,
            }));
          return {
            ...updated,
            memberships: activeMemberships,
          };
        },
      ),
    },
    roomMembership: {
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { roomId?: string; guestId?: string; leftAt?: null };
        }) =>
          memberships.find(
            (m) =>
              (where.roomId === undefined || m.roomId === where.roomId) &&
              (where.guestId === undefined || m.guestId === where.guestId) &&
              (where.leftAt === undefined || m.leftAt === null),
          ) ?? null,
      ),
      findMany: vi.fn(
        async ({ where }: { where: { guestId?: string; leftAt?: null } }) =>
          memberships
            .filter(
              (m) =>
                (where.guestId === undefined || m.guestId === where.guestId) &&
                (where.leftAt === undefined || m.leftAt === null),
            )
            .map((m) => ({
              ...m,
              room: rooms.get(m.roomId)!,
            })),
      ),
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { roomId_guestId: { roomId: string; guestId: string } };
        }) =>
          memberships.find(
            (m) =>
              m.roomId === where.roomId_guestId.roomId &&
              m.guestId === where.roomId_guestId.guestId,
          ) ?? null,
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { roomId_guestId: { roomId: string; guestId: string } };
          data: Partial<StoredMembership>;
        }) => {
          const idx = memberships.findIndex(
            (m) =>
              m.roomId === where.roomId_guestId.roomId &&
              m.guestId === where.roomId_guestId.guestId,
          );
          memberships[idx] = { ...memberships[idx]!, ...data };
          return { ...memberships[idx]! };
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { roomId?: string; leftAt?: null };
          data: Partial<StoredMembership>;
        }) => {
          let count = 0;
          for (let i = 0; i < memberships.length; i++) {
            const m = memberships[i]!;
            if (
              (where.roomId === undefined || m.roomId === where.roomId) &&
              (where.leftAt === undefined || m.leftAt === null)
            ) {
              memberships[i] = { ...m, ...data };
              count++;
            }
          }
          return { count };
        },
      ),
    },
    match: {
      create: vi.fn(
        async ({
          data,
        }: {
          data: {
            id: string;
            roomId: string;
            status: MatchStatus;
            currentRoundNumber: number;
            playerOneGuestId: string;
            playerTwoGuestId: string;
            startedAt?: Date | null;
          };
        }) => {
          const match: StoredMatch = {
            id: data.id,
            roomId: data.roomId,
            status: data.status,
            currentRoundNumber: data.currentRoundNumber,
            playerOneGuestId: data.playerOneGuestId,
            playerTwoGuestId: data.playerTwoGuestId,
            playerOneScore: 0,
            playerTwoScore: 0,
            startedAt: data.startedAt ?? null,
            createdAt: new Date(),
          };
          matches.set(match.id, match);
          return { ...match };
        },
      ),
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { id?: string; roomId?: string; status?: MatchStatus };
        }) => {
          for (const match of Array.from(matches.values()).reverse()) {
            if (
              (where.id === undefined || match.id === where.id) &&
              (where.roomId === undefined || match.roomId === where.roomId) &&
              (where.status === undefined || match.status === where.status)
            ) {
              return { ...match };
            }
          }
          return null;
        },
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<StoredMatch>;
        }) => {
          const existing = matches.get(where.id)!;
          const updated = { ...existing, ...data };
          matches.set(where.id, updated);
          return { ...updated };
        },
      ),
    },
    $transaction: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => {
      return fn({
        ...prisma,
        $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
      });
    }),
  };

  function seedLobbyRoom(params: {
    roomId: string;
    hostId: string;
    guestId?: string;
    hostReady?: boolean;
    guestReady?: boolean;
  }) {
    const now = new Date();
    rooms.set(params.roomId, {
      id: params.roomId,
      code: 'CNTDWN',
      hostId: params.hostId,
      status: 'LOBBY',
      joinOpen: true,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: now,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    memberships.push({
      id: `mem_${membershipCounter++}`,
      roomId: params.roomId,
      guestId: params.hostId,
      isReady: params.hostReady ?? false,
      joinedAt: new Date(now.getTime()),
      leftAt: null,
    });
    if (params.guestId) {
      memberships.push({
        id: `mem_${membershipCounter++}`,
        roomId: params.roomId,
        guestId: params.guestId,
        isReady: params.guestReady ?? false,
        joinedAt: new Date(now.getTime() + 10),
        leftAt: null,
      });
    }
  }

  return { prisma, rooms, memberships, matches, seedLobbyRoom };
}

function emitGameStart(socket: Socket, roomId: string): Promise<SocketAck> {
  return new Promise((resolve) => {
    socket.emit(SOCKET_EVENTS.GAME_START, { roomId }, (ack: SocketAck) =>
      resolve(ack),
    );
  });
}

function emitPlayerReady(
  socket: Socket,
  roomId: string,
  isReady: boolean,
): Promise<SocketAck<{ player: unknown }>> {
  return new Promise((resolve) => {
    socket.emit(
      SOCKET_EVENTS.PLAYER_READY,
      { roomId, isReady },
      (ack: SocketAck<{ player: unknown }>) => resolve(ack),
    );
  });
}

function emitLeaveRoom(socket: Socket): Promise<SocketAck<void>> {
  return new Promise((resolve) => {
    socket.emit(SOCKET_EVENTS.ROOM_LEAVE, (ack: SocketAck<void>) =>
      resolve(ack),
    );
  });
}

describe('M4.2 MatchCountdownService & Socket.IO countdown flow', () => {
  let db: ReturnType<typeof createInMemoryCountdownDb>;
  let countdownService: MatchCountdownService;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let onCountdownCompleted: ReturnType<typeof vi.fn>;
  const openSockets: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryCountdownDb();
    countdownService = new MatchCountdownService();
    onCountdownCompleted = vi.fn();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      onCountdownCompleted: onCountdownCompleted as never,
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    countdownService.shutdown();
    for (const sock of openSockets) {
      sock.disconnect();
    }
    openSockets.length = 0;
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }
  });

  async function connectGuest(username: string) {
    const created = await createGuestSession(
      { username, avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const sock = connectSocketClient(baseUrl, {
      transports: ['websocket'],
      autoConnect: false,
      extraHeaders: {
        cookie: `${GUEST_SESSION_COOKIE_NAME}=${created.rawToken}`,
      },
    });
    openSockets.push(sock);
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('connect_error', reject);
      sock.connect();
    });
    return { guest: created.guest, socket: sock };
  }

  it('rejects non-host, not-ready, solo-room, and outsider GAME_START requests', async () => {
    const host = await connectGuest('HostOne');
    const guest = await connectGuest('GuestTwo');
    const outsider = await connectGuest('Outsider');

    // Solo room (only 1 active member)
    db.seedLobbyRoom({
      roomId: 'room_solo',
      hostId: host.guest.guestId,
      hostReady: true,
    });
    host.socket.emit('room:join', { roomId: 'room_solo' });
    const soloAck = await emitGameStart(host.socket, 'room_solo');
    expect(soloAck.ok).toBe(false);

    // 2 players, not ready
    db.seedLobbyRoom({
      roomId: 'room_1',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      hostReady: true,
      guestReady: false,
    });

    const notReadyAck = await emitGameStart(host.socket, 'room_1');
    expect(notReadyAck.ok).toBe(false);

    // Both ready, non-host rejected, outsider rejected
    await setPlayerReady(guest.guest, 'room_1', true, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
    });
    const nonHostAck = await emitGameStart(guest.socket, 'room_1');
    expect(nonHostAck.ok).toBe(false);
    const outsiderAck = await emitGameStart(outsider.socket, 'room_1');
    expect(outsiderAck.ok).toBe(false);
    const outsiderCancelAck = await emitPlayerReady(
      outsider.socket,
      'room_1',
      false,
    );
    expect(outsiderCancelAck.ok).toBe(false);

    expect(countdownService.hasActiveCountdown('room_1')).toBe(false);
  });

  it('starts a 5-second countdown, rejects duplicate start, and completes after 5s', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    const host = await connectGuest('HostStart');
    const guest = await connectGuest('GuestStart');
    db.seedLobbyRoom({
      roomId: 'room_1',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      hostReady: true,
      guestReady: true,
    });

    // Reconnect both so they join room_1 channel
    host.socket.disconnect();
    guest.socket.disconnect();
    const hostConn = await connectGuest('HostStart2');
    const guestConn = await connectGuest('GuestStart2');
    db.seedLobbyRoom({
      roomId: 'room_2',
      hostId: hostConn.guest.guestId,
      guestId: guestConn.guest.guestId,
      hostReady: true,
      guestReady: true,
    });
    // Force channel join by reconnecting with existing memberships
    const host2 = connectSocketClient(baseUrl, {
      transports: ['websocket'],
      autoConnect: false,
      extraHeaders: {
        cookie: (hostConn.socket.io.opts.extraHeaders as Record<string, string>)
          .cookie,
      },
    });
    openSockets.push(host2);

    const events: GameCountdownPayload[] = [];
    const roomUpdates: RoomState[] = [];
    guestConn.socket.on(SOCKET_EVENTS.GAME_COUNTDOWN, (p) => events.push(p));
    guestConn.socket.on(SOCKET_EVENTS.ROOM_UPDATED, (p) =>
      roomUpdates.push(p.room),
    );

    const startRes = await countdownService.startInitialCountdown(
      hostConn.guest,
      'room_2',
      {
        prisma: db.prisma as never,
        io,
        onCountdownCompleted: onCountdownCompleted as never,
      },
    );
    expect(startRes.countdown.secondsRemaining).toBe(5);
    expect(startRes.countdown.cancelled).toBe(false);
    expect(startRes.room.status).toBe('COUNTDOWN');

    // Duplicate start rejected
    await expect(
      countdownService.startInitialCountdown(hostConn.guest, 'room_2', {
        prisma: db.prisma as never,
        io,
      }),
    ).rejects.toThrow(/already in progress/i);

    await vi.advanceTimersByTimeAsync(COUNTDOWN_DURATION_MS - 1);
    expect(onCountdownCompleted).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onCountdownCompleted).toHaveBeenCalledTimes(1);
    expect(onCountdownCompleted.mock.calls[0]![0]).toMatchObject({
      roomId: 'room_2',
      matchId: startRes.countdown.matchId,
      playerOneGuestId: hostConn.guest.guestId,
      playerTwoGuestId: guestConn.guest.guestId,
    });
    expect(countdownService.hasActiveCountdown('room_2')).toBe(false);
  });

  it('cancels countdown on Not Ready, resets both players to Not Ready, and blocks stale/older callbacks', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    const host = await connectGuest('CancelHost');
    const guest = await connectGuest('CancelGuest');
    db.seedLobbyRoom({
      roomId: 'room_1',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      hostReady: true,
      guestReady: true,
    });

    const firstStart = await countdownService.startInitialCountdown(
      host.guest,
      'room_1',
      {
        prisma: db.prisma as never,
        io,
        onCountdownCompleted: onCountdownCompleted as never,
      },
    );
    expect(db.rooms.get('room_1')!.status).toBe('COUNTDOWN');

    // Guest becomes Not Ready via setPlayerReady -> cancels countdown and resets BOTH players
    const updatedRoom = await setPlayerReady(guest.guest, 'room_1', false, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      io,
    });
    expect(updatedRoom.status).toBe('LOBBY');
    expect(updatedRoom.players.every((p) => p.isReady === false)).toBe(true);
    expect(countdownService.hasActiveCountdown('room_1')).toBe(false);

    // Advancing past 5s must NOT fire stale callback
    await vi.advanceTimersByTimeAsync(COUNTDOWN_DURATION_MS + 100);
    expect(onCountdownCompleted).not.toHaveBeenCalled();

    // Direct stale token completion attempt is also ignored
    const staleResult = await countdownService.completeCountdown(
      'room_1',
      'stale-token',
      {
        prisma: db.prisma as never,
        io,
        onCountdownCompleted: onCountdownCompleted as never,
      },
    );
    expect(staleResult).toBeNull();
    expect(onCountdownCompleted).not.toHaveBeenCalled();

    // Both players ready again and start a newer countdown (gen 2)
    await setPlayerReady(host.guest, 'room_1', true, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
    });
    await setPlayerReady(guest.guest, 'room_1', true, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
    });
    const secondStart = await countdownService.startInitialCountdown(
      host.guest,
      'room_1',
      {
        prisma: db.prisma as never,
        io,
        onCountdownCompleted: onCountdownCompleted as never,
      },
    );
    expect(secondStart.countdown.matchId).not.toBe(
      firstStart.countdown.matchId,
    );

    // Old callback cannot affect newer countdown
    await countdownService.completeCountdown('room_1', 'old-token', {
      prisma: db.prisma as never,
      io,
      onCountdownCompleted: onCountdownCompleted as never,
    });
    expect(countdownService.hasActiveCountdown('room_1')).toBe(true);
    expect(onCountdownCompleted).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(COUNTDOWN_DURATION_MS);
    expect(onCountdownCompleted).toHaveBeenCalledTimes(1);
    expect(onCountdownCompleted.mock.calls[0]![0].matchId).toBe(
      secondStart.countdown.matchId,
    );
  });

  it('cancels countdown on player departure and clears timers on shutdown', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    const host = await connectGuest('LeaveHost');
    const guest = await connectGuest('LeaveGuest');
    db.seedLobbyRoom({
      roomId: 'room_1',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      hostReady: true,
      guestReady: true,
    });

    await countdownService.startInitialCountdown(host.guest, 'room_1', {
      prisma: db.prisma as never,
      io,
      onCountdownCompleted: onCountdownCompleted as never,
    });

    const leaveAck = await emitLeaveRoom(guest.socket);
    expect(leaveAck.ok).toBe(true);
    expect(db.rooms.get('room_1')!.status).toBe('LOBBY');
    expect(countdownService.hasActiveCountdown('room_1')).toBe(false);

    await vi.advanceTimersByTimeAsync(COUNTDOWN_DURATION_MS + 100);
    expect(onCountdownCompleted).not.toHaveBeenCalled();

    // Shutdown clears active timers cleanly
    const p3 = await connectGuest('ShutGuest');
    db.seedLobbyRoom({
      roomId: 'room_shut',
      hostId: host.guest.guestId,
      guestId: p3.guest.guestId,
      hostReady: true,
      guestReady: true,
    });
    await countdownService.startInitialCountdown(host.guest, 'room_shut', {
      prisma: db.prisma as never,
      io,
      onCountdownCompleted: onCountdownCompleted as never,
    });
    countdownService.shutdown();
    expect(countdownService.hasActiveCountdown('room_shut')).toBe(false);
    await vi.advanceTimersByTimeAsync(COUNTDOWN_DURATION_MS + 100);
    expect(onCountdownCompleted).not.toHaveBeenCalled();
  });

  it('serializes race between Not Ready cancellation and countdown completion safely', async () => {
    const host = await connectGuest('RaceHost');
    const guest = await connectGuest('RaceGuest');
    db.seedLobbyRoom({
      roomId: 'room_race',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      hostReady: true,
      guestReady: true,
    });

    await countdownService.startInitialCountdown(host.guest, 'room_race', {
      prisma: db.prisma as never,
      io,
      onCountdownCompleted: onCountdownCompleted as never,
    });

    // Queue Not Ready cancellation first, then concurrent completion check
    const cancelPromise = setPlayerReady(guest.guest, 'room_race', false, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      io,
    });
    const completePromise = countdownService.completeCountdown(
      'room_race',
      'any-token',
      {
        prisma: db.prisma as never,
        io,
        onCountdownCompleted: onCountdownCompleted as never,
      },
    );

    const [roomAfter, completeRes] = await Promise.all([
      cancelPromise,
      completePromise,
    ]);
    expect(roomAfter.status).toBe('LOBBY');
    expect(completeRes).toBeNull();
    expect(onCountdownCompleted).not.toHaveBeenCalled();
  });

  it('starts the 5-second countdown from post-commit time so lock/transaction delay does not shorten it', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const host = await connectGuest('DelayHost');
    const guest = await connectGuest('DelayGuest');
    db.seedLobbyRoom({
      roomId: 'room_delay',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      hostReady: true,
      guestReady: true,
    });

    // Simulate a 2,000ms delay inside the startInitialCountdown transaction before commit
    const origTx = db.prisma.$transaction;
    db.prisma.$transaction = vi
      .fn(origTx)
      .mockImplementationOnce(async (fn) => {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return origTx(fn);
      });

    const startPromise = countdownService.startInitialCountdown(
      host.guest,
      'room_delay',
      {
        prisma: db.prisma as never,
        io,
        onCountdownCompleted: onCountdownCompleted as never,
      },
    );

    await vi.advanceTimersByTimeAsync(2000);
    const startRes = await startPromise;

    // endsAt must be 5,000ms after commit (12:00:02 + 5s = 12:00:07), not pre-lock (12:00:05)
    expect(startRes.countdown.endsAt).toBe('2026-12-06T12:00:07.000Z');
    expect(countdownService.getActiveCountdown('room_delay')?.endsAtMs).toBe(
      new Date('2026-12-06T12:00:07.000Z').getTime(),
    );

    await vi.advanceTimersByTimeAsync(COUNTDOWN_DURATION_MS - 1);
    expect(onCountdownCompleted).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onCountdownCompleted).toHaveBeenCalledTimes(1);
  });
});
