import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type GameStartedPayload,
  type MatchStatus,
  type RoundEndedPayload,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Difficulty,
  RoundStatus,
} from '../dist/generated/prisma/client.js';
import { DrawingStreamService } from '../dist/modules/drawing/drawingStream.service.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import { MatchCountdownService } from '../dist/modules/match/matchCountdown.service.js';
import { MatchRoundSetupService } from '../dist/modules/match/matchRoundSetup.service.js';
import { MatchTimerService } from '../dist/modules/match/matchTimer.service.js';
import { leaveRoom } from '../dist/modules/rooms/rooms.service.js';
import { createSocketServer } from '../dist/sockets/index.js';
import {
  roomChannel,
  type TypedSocketServer,
} from '../dist/sockets/channels.js';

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
  difficulty: Difficulty;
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
  winnerGuestId: string | null;
  startedAt: Date | null;
  createdAt: Date;
}

interface StoredRound {
  id: string;
  matchId: string;
  roundNumber: number;
  isSuddenDeath: boolean;
  targetWord: string;
  status: RoundStatus;
  startedAt: Date | null;
  endsAt: Date | null;
  endedAt: Date | null;
}

function createInMemoryTimerDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
  const rounds = new Map<string, StoredRound>();
  const submissions: Array<{ roundId: string; guestId: string }> = [];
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
      updateMany: vi.fn(async () => ({ count: 0 })),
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
            winnerGuestId: null,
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
    round: {
      findMany: vi.fn(async ({ where }: { where: { matchId: string } }) =>
        Array.from(rounds.values())
          .filter((r) => r.matchId === where.matchId)
          .sort((a, b) => a.roundNumber - b.roundNumber)
          .map((r) => ({ ...r })),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { id?: string; matchId?: string } }) =>
          Array.from(rounds.values()).find(
            (r) =>
              (where.id === undefined || r.id === where.id) &&
              (where.matchId === undefined || r.matchId === where.matchId),
          ) ?? null,
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const round = rounds.get(where.id);
        if (!round) {
          return null;
        }
        const match = matches.get(round.matchId)!;
        return {
          ...round,
          match,
          submissions: submissions.filter((s) => s.roundId === round.id),
        };
      }),
      create: vi.fn(
        async ({
          data,
        }: {
          data: {
            id: string;
            matchId: string;
            roundNumber: number;
            isSuddenDeath: boolean;
            targetWord: string;
            status: RoundStatus;
            startedAt: Date;
            endsAt: Date;
          };
        }) => {
          const round: StoredRound = {
            id: data.id,
            matchId: data.matchId,
            roundNumber: data.roundNumber,
            isSuddenDeath: data.isSuddenDeath,
            targetWord: data.targetWord,
            status: data.status,
            startedAt: data.startedAt,
            endsAt: data.endsAt,
            endedAt: null,
          };
          rounds.set(round.id, round);
          return { ...round };
        },
      ),
    },
    $transaction: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) =>
      fn({
        ...prisma,
        $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
      }),
    ),
  };

  function seedCountdownRoom(params: {
    roomId: string;
    hostId: string;
    guestId: string;
    roundDurationSeconds?: number;
  }) {
    const now = new Date();
    rooms.set(params.roomId, {
      id: params.roomId,
      code: 'TMR234',
      hostId: params.hostId,
      status: 'LOBBY',
      joinOpen: true,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: params.roundDurationSeconds ?? 90,
      lastActivityAt: now,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    memberships.push(
      {
        id: `mem_${membershipCounter++}`,
        roomId: params.roomId,
        guestId: params.hostId,
        isReady: true,
        joinedAt: new Date(now.getTime()),
        leftAt: null,
      },
      {
        id: `mem_${membershipCounter++}`,
        roomId: params.roomId,
        guestId: params.guestId,
        isReady: true,
        joinedAt: new Date(now.getTime() + 10),
        leftAt: null,
      },
    );
  }

  return { prisma, rooms, matches, rounds, seedCountdownRoom };
}

describe('M4.4 MatchTimerService & authoritative round timer', () => {
  let db: ReturnType<typeof createInMemoryTimerDb>;
  let countdownService: MatchCountdownService;
  let roundSetupService: MatchRoundSetupService;
  let timerService: MatchTimerService;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  const openSockets: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryTimerDb();
    countdownService = new MatchCountdownService();
    roundSetupService = new MatchRoundSetupService();
    timerService = new MatchTimerService();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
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
    timerService.shutdown();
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

  async function createGuestAndSocket(username: string) {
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
    return { guest: created.guest, rawToken: created.rawToken, socket: sock };
  }

  async function connectRawToken(rawToken: string) {
    const sock = connectSocketClient(baseUrl, {
      transports: ['websocket'],
      autoConnect: false,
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

  it('schedules authoritative round timer from persisted endsAt after M4.3 commit and fires ROUND_ENDED once at deadline', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const host = await createGuestAndSocket('TmrHost');
    const guest = await createGuestAndSocket('TmrGuest');
    db.seedCountdownRoom({
      roomId: 'room_1',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      roundDurationSeconds: 90,
    });

    const hostSock = await connectRawToken(host.rawToken);
    const guestSock = await connectRawToken(guest.rawToken);

    const startedA: GameStartedPayload[] = [];
    const startedB: GameStartedPayload[] = [];
    hostSock.on(SOCKET_EVENTS.GAME_STARTED, (p) => startedA.push(p));
    guestSock.on(SOCKET_EVENTS.GAME_STARTED, (p) => startedB.push(p));

    const roomEmits: Array<{ event: string; payload: unknown }> = [];
    const originalTo = io.to.bind(io);
    vi.spyOn(io, 'to').mockImplementation((room) => {
      const broadcaster = originalTo(room);
      const originalEmit = broadcaster.emit.bind(broadcaster);
      return {
        ...broadcaster,
        emit: (event: string, payload: unknown) => {
          if (room === roomChannel('room_1')) {
            roomEmits.push({ event, payload });
          }
          return originalEmit(event as never, payload as never);
        },
      } as ReturnType<TypedSocketServer['to']>;
    });

    const startRes = await countdownService.startInitialCountdown(
      host.guest,
      'room_1',
      { prisma: db.prisma as never, io },
    );
    countdownService.clearRoom('room_1');

    const onRoundExpired = vi.fn();
    const setupRes = await roundSetupService.setupNextRound(
      {
        roomId: 'room_1',
        matchId: startRes.countdown.matchId,
        playerOneGuestId: host.guest.guestId,
        playerTwoGuestId: guest.guest.guestId,
        roomState: startRes.room,
      },
      {
        prisma: db.prisma as never,
        matchTimerService: timerService,
        onRoundExpired,
        io,
        random: () => 0,
      },
    );

    expect(setupRes.gameStarted.startedAt).toBe('2026-12-06T12:00:00.000Z');
    expect(setupRes.gameStarted.endsAt).toBe('2026-12-06T12:01:30.000Z');
    expect(startedA[0]).toEqual(startedB[0]);
    expect(
      timerService.hasActiveTimer('room_1', setupRes.gameStarted.roundId),
    ).toBe(true);

    // Duplicate schedule for the same round does not create a second timer
    const dupSchedule = timerService.scheduleRoundTimer({
      roomId: 'room_1',
      matchId: setupRes.gameStarted.matchId,
      roundId: setupRes.gameStarted.roundId,
      roundNumber: 1,
      startedAt: new Date(setupRes.gameStarted.startedAt),
      endsAt: new Date(setupRes.gameStarted.endsAt),
    });
    expect(dupSchedule.scheduled).toBe(false);

    // Does not fire 1ms before deadline
    await vi.advanceTimersByTimeAsync(89_999);
    expect(onRoundExpired).not.toHaveBeenCalled();
    expect(
      roomEmits.filter((e) => e.event === SOCKET_EVENTS.ROUND_ENDED),
    ).toHaveLength(0);

    // Fires at exact deadline
    await vi.advanceTimersByTimeAsync(1);
    expect(onRoundExpired).toHaveBeenCalledTimes(1);
    expect(onRoundExpired.mock.calls[0]![0]).toMatchObject({
      roomId: 'room_1',
      matchId: setupRes.gameStarted.matchId,
      roundId: setupRes.gameStarted.roundId,
      roundNumber: 1,
    });
    const roundEndedEmits = roomEmits.filter(
      (e) => e.event === SOCKET_EVENTS.ROUND_ENDED,
    );
    expect(roundEndedEmits).toHaveLength(1);
    expect(roundEndedEmits[0]!.payload as RoundEndedPayload).toMatchObject({
      roomId: 'room_1',
      roundId: setupRes.gameStarted.roundId,
      reason: 'timer_expired',
      endedAt: '2026-12-06T12:01:30.000Z',
    });

    // Rejects drawing operations at/after authoritative deadline
    const streamService = new DrawingStreamService();
    await expect(
      streamService.acceptBatch(
        host.guest,
        {
          roomId: 'room_1',
          roundId: setupRes.gameStarted.roundId,
          operations: [
            {
              clientOperationId: 'late_1',
              operation: { type: 'clear', sequence: 0 },
            },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date() },
      ),
    ).rejects.toThrow(/locked/i);
  });

  it('prevents duplicate/concurrent expiry callbacks, stale round tokens, and already-transitioned rounds', async () => {
    const host = await createGuestAndSocket('ExpHost');
    const guest = await createGuestAndSocket('ExpGuest');
    db.seedCountdownRoom({
      roomId: 'room_exp',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      roundDurationSeconds: 45,
    });

    const startRes = await countdownService.startInitialCountdown(
      host.guest,
      'room_exp',
      { prisma: db.prisma as never, io },
    );
    countdownService.clearRoom('room_exp');

    const onRoundExpired = vi.fn();
    const setupRes = await roundSetupService.setupNextRound(
      {
        roomId: 'room_exp',
        matchId: startRes.countdown.matchId,
        playerOneGuestId: host.guest.guestId,
        playerTwoGuestId: guest.guest.guestId,
        roomState: startRes.room,
      },
      {
        prisma: db.prisma as never,
        matchTimerService: timerService,
        onRoundExpired,
        io,
      },
    );

    // Concurrent expiry calls with valid token -> executes at most once
    const sched = timerService.scheduleRoundTimer({
      roomId: 'room_exp',
      matchId: setupRes.gameStarted.matchId,
      roundId: setupRes.gameStarted.roundId,
      roundNumber: 1,
      startedAt: new Date(setupRes.gameStarted.startedAt),
      endsAt: new Date(setupRes.gameStarted.endsAt),
    });

    const [e1, e2] = await Promise.all([
      timerService.handleRoundExpiry('room_exp', sched.token, {
        prisma: db.prisma as never,
        io,
        onRoundExpired,
      }),
      timerService.handleRoundExpiry('room_exp', sched.token, {
        prisma: db.prisma as never,
        io,
        onRoundExpired,
      }),
    ]);
    expect([e1 !== null, e2 !== null].filter(Boolean)).toHaveLength(1);
    expect(onRoundExpired).toHaveBeenCalledTimes(1);

    // Stale token for an older round cannot expire a newer round
    const newer = timerService.scheduleRoundTimer({
      roomId: 'room_exp',
      matchId: setupRes.gameStarted.matchId,
      roundId: 'round_2',
      roundNumber: 2,
      startedAt: new Date(),
      endsAt: new Date(Date.now() + 30_000),
    });
    expect(newer.scheduled).toBe(true);
    const staleRes = await timerService.handleRoundExpiry(
      'room_exp',
      sched.token,
      { prisma: db.prisma as never, io, onRoundExpired },
    );
    expect(staleRes).toBeNull();
    expect(timerService.hasActiveTimer('room_exp', 'round_2')).toBe(true);

    // Already-transitioned round/match does not expire
    db.rooms.get('room_exp')!.status = 'MATCH_COMPLETED';
    const transitionedRes = await timerService.handleRoundExpiry(
      'room_exp',
      newer.token,
      { prisma: db.prisma as never, io, onRoundExpired },
    );
    expect(transitionedRes).toBeNull();
    expect(onRoundExpired).toHaveBeenCalledTimes(1);
  });

  it('clears timers on failed round setup, room closure, and shutdown', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    const host = await createGuestAndSocket('ClnHost');
    const guest = await createGuestAndSocket('ClnGuest');
    db.seedCountdownRoom({
      roomId: 'room_cln',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      roundDurationSeconds: 30,
    });

    const startRes = await countdownService.startInitialCountdown(
      host.guest,
      'room_cln',
      { prisma: db.prisma as never, io },
    );
    countdownService.clearRoom('room_cln');

    // Failed round setup leaves NO scheduled timer
    db.prisma.round.create.mockRejectedValueOnce(new Error('DB failure'));
    await expect(
      roundSetupService.setupNextRound(
        {
          roomId: 'room_cln',
          matchId: startRes.countdown.matchId,
          playerOneGuestId: host.guest.guestId,
          playerTwoGuestId: guest.guest.guestId,
          roomState: startRes.room,
        },
        { prisma: db.prisma as never, matchTimerService: timerService, io },
      ),
    ).rejects.toThrow('DB failure');
    expect(timerService.hasActiveTimer('room_cln')).toBe(false);

    // Succeed round setup then close room via both players leaving
    const onRoundExpired = vi.fn();
    await roundSetupService.setupNextRound(
      {
        roomId: 'room_cln',
        matchId: startRes.countdown.matchId,
        playerOneGuestId: host.guest.guestId,
        playerTwoGuestId: guest.guest.guestId,
        roomState: startRes.room,
      },
      {
        prisma: db.prisma as never,
        matchTimerService: timerService,
        onRoundExpired,
        io,
      },
    );
    expect(timerService.hasActiveTimer('room_cln')).toBe(true);

    await leaveRoom(host.guest, 'room_cln', {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      matchTimerService: timerService,
      io,
    });
    await leaveRoom(guest.guest, 'room_cln', {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      matchTimerService: timerService,
      io,
    });
    expect(timerService.hasActiveTimer('room_cln')).toBe(false);
    // Repeated cleanup is safe
    expect(timerService.clearRoom('room_cln')).toBe(false);

    // Shutdown clears all timers across rooms
    timerService.scheduleRoundTimer({
      roomId: 'room_other',
      matchId: 'm_other',
      roundId: 'r_other',
      roundNumber: 1,
      startedAt: new Date(),
      endsAt: new Date(Date.now() + 30_000),
    });
    expect(timerService.hasActiveTimer('room_other')).toBe(true);
    timerService.shutdown();
    expect(timerService.hasActiveTimer('room_other')).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onRoundExpired).not.toHaveBeenCalled();
  });
});
