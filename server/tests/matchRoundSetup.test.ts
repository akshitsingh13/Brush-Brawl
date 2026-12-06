import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type GameCountdownPayload,
  type GameStartedPayload,
  type MatchStatus,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Difficulty,
  RoundStatus,
} from '../dist/generated/prisma/client.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import {
  COUNTDOWN_DURATION_MS,
  MatchCountdownService,
} from '../dist/modules/match/matchCountdown.service.js';
import { MatchRoundSetupService } from '../dist/modules/match/matchRoundSetup.service.js';
import { MatchTimerService } from '../dist/modules/match/matchTimer.service.js';
import { APPROVED_WORD_POOLS } from '../dist/modules/match/wordPool.js';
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
}

function createInMemoryRoundSetupDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
  const rounds = new Map<string, StoredRound>();
  let guestCounter = 1;
  let membershipCounter = 1;
  let txQueue = Promise.resolve();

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
          };
          rounds.set(round.id, round);
          return { ...round };
        },
      ),
    },
    $transaction: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => {
      // Snapshot state for rollback on error, and serialize transactions like lockRoomForUpdate
      const run = async () => {
        const roomSnapshot = new Map(
          Array.from(rooms.entries()).map(([k, v]) => [k, { ...v }]),
        );
        const matchSnapshot = new Map(
          Array.from(matches.entries()).map(([k, v]) => [k, { ...v }]),
        );
        const roundSnapshot = new Map(
          Array.from(rounds.entries()).map(([k, v]) => [k, { ...v }]),
        );
        try {
          return await fn({
            ...prisma,
            $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
          });
        } catch (error) {
          rooms.clear();
          for (const [k, v] of roomSnapshot) rooms.set(k, v);
          matches.clear();
          for (const [k, v] of matchSnapshot) matches.set(k, v);
          rounds.clear();
          for (const [k, v] of roundSnapshot) rounds.set(k, v);
          throw error;
        }
      };
      const next = txQueue.then(run, run);
      txQueue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }),
  };

  function seedLobbyRoom(params: {
    roomId: string;
    hostId: string;
    guestId: string;
    difficulty?: Difficulty;
    roundsCount?: 3 | 5;
  }) {
    const now = new Date();
    rooms.set(params.roomId, {
      id: params.roomId,
      code: 'RND234',
      hostId: params.hostId,
      status: 'LOBBY',
      joinOpen: true,
      difficulty: params.difficulty ?? 'medium',
      rounds: params.roundsCount ?? 3,
      roundDurationSeconds: 60,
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

  return { prisma, rooms, memberships, matches, rounds, seedLobbyRoom };
}

describe('M4.3 MatchRoundSetupService & countdown integration', () => {
  let db: ReturnType<typeof createInMemoryRoundSetupDb>;
  let countdownService: MatchCountdownService;
  let roundSetupService: MatchRoundSetupService;
  let matchTimerService: MatchTimerService;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  const openSockets: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryRoundSetupDb();
    countdownService = new MatchCountdownService();
    roundSetupService = new MatchRoundSetupService();
    matchTimerService = new MatchTimerService();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      onCountdownCompleted: (ctx) =>
        roundSetupService.setupNextRound(ctx, {
          prisma: db.prisma as never,
          matchTimerService,
          io,
          random: () => 0,
        }) as unknown as Promise<void>,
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
    matchTimerService.shutdown();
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

  async function reconnectIntoRoomChannel(rawToken: string) {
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

  it('creates exactly one round on countdown completion and emits identical word to both players', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });

    const host = await createGuestAndSocket('RndHost');
    const guest = await createGuestAndSocket('RndGuest');
    db.seedLobbyRoom({
      roomId: 'room_1',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      difficulty: 'hard',
      roundsCount: 3,
    });

    // Reconnect so both sockets join room_1 channel
    const hostSock = await reconnectIntoRoomChannel(host.rawToken);
    const guestSock = await reconnectIntoRoomChannel(guest.rawToken);

    const hostCountdowns: GameCountdownPayload[] = [];
    const hostStarted: GameStartedPayload[] = [];
    const guestStarted: GameStartedPayload[] = [];
    hostSock.on(SOCKET_EVENTS.GAME_COUNTDOWN, (p) => hostCountdowns.push(p));
    hostSock.on(SOCKET_EVENTS.GAME_STARTED, (p) => hostStarted.push(p));
    guestSock.on(SOCKET_EVENTS.GAME_STARTED, (p) => guestStarted.push(p));

    await countdownService.startInitialCountdown(host.guest, 'room_1', {
      prisma: db.prisma as never,
      io,
      onCountdownCompleted: (ctx) =>
        roundSetupService.setupNextRound(ctx, {
          prisma: db.prisma as never,
          io,
          random: () => 0,
        }) as unknown as Promise<void>,
    });

    // Word must not be exposed before countdown completion
    expect(hostStarted).toHaveLength(0);
    expect(guestStarted).toHaveLength(0);
    expect(JSON.stringify(hostCountdowns)).not.toContain(
      APPROVED_WORD_POOLS.hard[0]!,
    );

    await vi.advanceTimersByTimeAsync(COUNTDOWN_DURATION_MS);

    expect(db.rounds.size).toBe(1);
    const createdRound = Array.from(db.rounds.values())[0]!;
    expect(createdRound.roundNumber).toBe(1);
    expect(createdRound.isSuddenDeath).toBe(false);
    expect(createdRound.status).toBe('ACTIVE');
    expect(createdRound.targetWord).toBe(APPROVED_WORD_POOLS.hard[0]);
    expect(db.rooms.get('room_1')!.status).toBe('ROUND_ACTIVE');
    expect(db.matches.get(createdRound.matchId)!.status).toBe('ROUND_ACTIVE');

    expect(hostStarted).toHaveLength(1);
    expect(guestStarted).toHaveLength(1);
    expect(hostStarted[0]).toEqual(guestStarted[0]);
    expect(hostStarted[0]!.targetWord).toBe(APPROVED_WORD_POOLS.hard[0]);
  });

  it('prevents duplicate/concurrent callbacks from creating extra rounds or consuming words', async () => {
    const host = await createGuestAndSocket('DupHost');
    const guest = await createGuestAndSocket('DupGuest');
    db.seedLobbyRoom({
      roomId: 'room_dup',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      difficulty: 'easy',
    });

    const startRes = await countdownService.startInitialCountdown(
      host.guest,
      'room_dup',
      { prisma: db.prisma as never, io },
    );
    countdownService.clearRoom('room_dup');

    const ctx = {
      roomId: 'room_dup',
      matchId: startRes.countdown.matchId,
      playerOneGuestId: host.guest.guestId,
      playerTwoGuestId: guest.guest.guestId,
      roomState: startRes.room,
    };

    const [r1, r2] = await Promise.allSettled([
      roundSetupService.setupNextRound(ctx, {
        prisma: db.prisma as never,
        io,
        random: () => 0,
      }),
      roundSetupService.setupNextRound(ctx, {
        prisma: db.prisma as never,
        io,
        random: () => 0,
      }),
    ]);

    expect([r1.status, r2.status].sort()).toEqual(['fulfilled', 'rejected']);
    expect(db.rounds.size).toBe(1);
  });

  it('rolls back atomically on transaction failure without consuming a word or emitting GAME_STARTED', async () => {
    const host = await createGuestAndSocket('FailHost');
    const guest = await createGuestAndSocket('FailGuest');
    db.seedLobbyRoom({
      roomId: 'room_fail',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      difficulty: 'medium',
    });

    const hostSock = await reconnectIntoRoomChannel(host.rawToken);
    const startedEvents: GameStartedPayload[] = [];
    hostSock.on(SOCKET_EVENTS.GAME_STARTED, (p) => startedEvents.push(p));

    const startRes = await countdownService.startInitialCountdown(
      host.guest,
      'room_fail',
      { prisma: db.prisma as never, io },
    );
    countdownService.clearRoom('room_fail');

    const ctx = {
      roomId: 'room_fail',
      matchId: startRes.countdown.matchId,
      playerOneGuestId: host.guest.guestId,
      playerTwoGuestId: guest.guest.guestId,
      roomState: startRes.room,
    };

    // Fail round.create once
    db.prisma.round.create.mockRejectedValueOnce(new Error('DB write failure'));
    await expect(
      roundSetupService.setupNextRound(ctx, {
        prisma: db.prisma as never,
        io,
        random: () => 0,
      }),
    ).rejects.toThrow('DB write failure');

    expect(db.rounds.size).toBe(0);
    expect(db.rooms.get('room_fail')!.status).toBe('COUNTDOWN');
    expect(startedEvents).toHaveLength(0);

    // Retry succeeds and still picks the first word (no word consumed by failed tx)
    const retried = await roundSetupService.setupNextRound(ctx, {
      prisma: db.prisma as never,
      io,
      random: () => 0,
    });
    expect(retried.gameStarted.targetWord).toBe(APPROVED_WORD_POOLS.medium[0]);
    expect(db.rounds.size).toBe(1);
    await vi.waitFor(() => {
      expect(startedEvents).toHaveLength(1);
    });
  });

  it('activates Sudden Death rounds using shared match word history without repeating regular words', async () => {
    const host = await createGuestAndSocket('SdHost');
    const guest = await createGuestAndSocket('SdGuest');
    db.seedLobbyRoom({
      roomId: 'room_sd',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      difficulty: 'easy',
      roundsCount: 3,
    });

    const startRes = await countdownService.startInitialCountdown(
      host.guest,
      'room_sd',
      { prisma: db.prisma as never, io },
    );
    countdownService.clearRoom('room_sd');

    // Seed 3 completed regular rounds using first 3 easy words
    const matchId = startRes.countdown.matchId;
    for (let i = 1; i <= 3; i++) {
      db.rounds.set(`r_${i}`, {
        id: `r_${i}`,
        matchId,
        roundNumber: i,
        isSuddenDeath: false,
        targetWord: APPROVED_WORD_POOLS.easy[i - 1]!,
        status: 'ENDED',
        startedAt: new Date(),
        endsAt: new Date(),
      });
    }
    db.matches.get(matchId)!.currentRoundNumber = 3;

    const sdRes = await roundSetupService.setupNextRound(
      {
        roomId: 'room_sd',
        matchId,
        playerOneGuestId: host.guest.guestId,
        playerTwoGuestId: guest.guest.guestId,
        roomState: startRes.room,
      },
      { prisma: db.prisma as never, io, random: () => 0 },
    );

    expect(sdRes.gameStarted.roundNumber).toBe(4);
    expect(sdRes.gameStarted.isSuddenDeath).toBe(true);
    expect(sdRes.gameStarted.targetWord).toBe(APPROVED_WORD_POOLS.easy[3]);
    expect(db.rooms.get('room_sd')!.status).toBe('SUDDEN_DEATH');
    expect(db.matches.get(matchId)!.status).toBe('SUDDEN_DEATH');
  });

  it('rejects invalid room/match state, unready players, and invalid difficulty pools', async () => {
    const host = await createGuestAndSocket('InvHost');
    const guest = await createGuestAndSocket('InvGuest');
    db.seedLobbyRoom({
      roomId: 'room_inv',
      hostId: host.guest.guestId,
      guestId: guest.guest.guestId,
      difficulty: 'easy',
    });

    // Room is in LOBBY, not COUNTDOWN
    await expect(
      roundSetupService.setupNextRound(
        {
          roomId: 'room_inv',
          matchId: 'missing_match',
          playerOneGuestId: host.guest.guestId,
          playerTwoGuestId: guest.guest.guestId,
          roomState: {
            id: 'room_inv',
            code: 'RND234',
            status: 'LOBBY',
            settings: {
              difficulty: 'easy',
              rounds: 3,
              roundDurationSeconds: 60,
            },
            players: [],
            hostId: host.guest.guestId,
            joinOpen: true,
            createdAt: new Date().toISOString(),
          },
        },
        { prisma: db.prisma as never, io },
      ),
    ).rejects.toThrow(/Cannot activate round/i);

    // Start countdown then unready one player in DB
    const startRes = await countdownService.startInitialCountdown(
      host.guest,
      'room_inv',
      { prisma: db.prisma as never, io },
    );
    countdownService.clearRoom('room_inv');
    db.memberships.find((m) => m.guestId === guest.guest.guestId)!.isReady =
      false;

    await expect(
      roundSetupService.setupNextRound(
        {
          roomId: 'room_inv',
          matchId: startRes.countdown.matchId,
          playerOneGuestId: host.guest.guestId,
          playerTwoGuestId: guest.guest.guestId,
          roomState: startRes.room,
        },
        { prisma: db.prisma as never, io },
      ),
    ).rejects.toThrow(/Ready/i);

    // Restore ready, pass invalid/empty pool
    db.memberships.find((m) => m.guestId === guest.guest.guestId)!.isReady =
      true;
    await expect(
      roundSetupService.setupNextRound(
        {
          roomId: 'room_inv',
          matchId: startRes.countdown.matchId,
          playerOneGuestId: host.guest.guestId,
          playerTwoGuestId: guest.guest.guestId,
          roomState: startRes.room,
        },
        {
          prisma: db.prisma as never,
          io,
          pools: { easy: [], medium: [], hard: [] },
        },
      ),
    ).rejects.toThrow(/Word pool/i);
  });
});
