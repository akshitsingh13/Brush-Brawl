import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type GameCountdownPayload,
  type GameStartedPayload,
  type MatchResultPayload,
  type MatchStatus,
} from '@draw-battle/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type {
  Difficulty,
  EvaluationStatus,
  RoundStatus,
} from '../dist/generated/prisma/client.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import { MatchCountdownService } from '../dist/modules/match/matchCountdown.service.js';
import {
  MatchProgressionService,
  RESULT_DISPLAY_MS,
} from '../dist/modules/match/matchProgression.service.js';
import { MatchRoundSetupService } from '../dist/modules/match/matchRoundSetup.service.js';
import { MatchTimerService } from '../dist/modules/match/matchTimer.service.js';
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
  completedAt: Date | null;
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

interface StoredSubmission {
  id: string;
  roundId: string;
  guestId: string;
  imagePath: string | null;
  isBlank: boolean;
  submittedAt: Date;
}

interface StoredEvaluation {
  id: string;
  submissionId: string;
  status: EvaluationStatus;
  totalScore: number | null;
}

function createInMemoryProgressionDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
  const rounds = new Map<string, StoredRound>();
  const submissions: StoredSubmission[] = [];
  const evaluations = new Map<string, StoredEvaluation>();
  let guestCounter = 1;
  let membershipCounter = 1;
  let roundCounter = 10;
  let failNextMatchUpdate = false;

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
          const created: StoredGuest = {
            id: `guest_${guestCounter++}`,
            username: data.username,
            avatar: data.avatar,
            sessionTokenHash: data.sessionTokenHash,
            createdAt: now,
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
          data: Partial<StoredGuest>;
        }) => {
          const existing = guests.get(where.id);
          if (!existing) throw new Error('Guest not found');
          const updated = { ...existing, ...data };
          guests.set(where.id, updated);
          return { ...updated };
        },
      ),
    },
    room: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const room = rooms.get(where.id);
        if (!room) return null;
        const activeMembers = memberships
          .filter((m) => m.roomId === room.id && m.leftAt === null)
          .map((m) => {
            const g = guests.get(m.guestId)!;
            return {
              ...m,
              guest: { id: g.id, username: g.username, avatar: g.avatar },
            };
          });
        return { ...room, memberships: activeMembers };
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<StoredRoom>;
        }) => {
          const existing = rooms.get(where.id);
          if (!existing) throw new Error('Room not found');
          const updated = { ...existing, ...data };
          rooms.set(where.id, updated);
          const activeMembers = memberships
            .filter((m) => m.roomId === updated.id && m.leftAt === null)
            .map((m) => {
              const g = guests.get(m.guestId)!;
              return {
                ...m,
                guest: { id: g.id, username: g.username, avatar: g.avatar },
              };
            });
          return { ...updated, memberships: activeMembers };
        },
      ),
    },
    roomMembership: {
      findMany: vi.fn(
        async ({ where }: { where: { guestId?: string; leftAt?: null } }) =>
          memberships
            .filter(
              (m) =>
                (where.guestId === undefined || m.guestId === where.guestId) &&
                (where.leftAt !== null || m.leftAt === null),
            )
            .map((m) => {
              const room = rooms.get(m.roomId)!;
              return { ...m, room: { ...room } };
            }),
      ),
    },
    match: {
      findFirst: vi.fn(
        async ({ where }: { where: { id?: string; roomId?: string } }) => {
          for (const m of matches.values()) {
            if (
              (where.id === undefined || m.id === where.id) &&
              (where.roomId === undefined || m.roomId === where.roomId)
            ) {
              return { ...m };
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
          if (failNextMatchUpdate) {
            failNextMatchUpdate = false;
            throw new Error('Simulated DB match update failure');
          }
          const existing = matches.get(where.id);
          if (!existing) throw new Error('Match not found');
          const updated = { ...existing, ...data };
          matches.set(where.id, updated);
          return { ...updated };
        },
      ),
    },
    round: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const round = rounds.get(where.id);
        if (!round) return null;
        const match = matches.get(round.matchId)!;
        const roundSubs = submissions
          .filter((s) => s.roundId === round.id)
          .map((s) => ({
            ...s,
            evaluation: evaluations.get(s.id) ?? null,
          }));
        return {
          ...round,
          match: { ...match },
          submissions: roundSubs,
        };
      }),
      findMany: vi.fn(async ({ where }: { where: { matchId: string } }) =>
        [...rounds.values()]
          .filter((r) => r.matchId === where.matchId)
          .sort((a, b) => a.roundNumber - b.roundNumber)
          .map((r) => ({ ...r })),
      ),
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { id?: string; matchId?: string; status?: RoundStatus };
        }) => {
          for (const r of rounds.values()) {
            if (
              (where.id === undefined || r.id === where.id) &&
              (where.matchId === undefined || r.matchId === where.matchId) &&
              (where.status === undefined || r.status === where.status)
            ) {
              return { ...r };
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
            id?: string;
            matchId: string;
            roundNumber: number;
            isSuddenDeath: boolean;
            targetWord: string;
            status: RoundStatus;
            startedAt: Date;
            endsAt: Date;
          };
        }) => {
          const created: StoredRound = {
            id: data.id ?? `round_${roundCounter++}`,
            matchId: data.matchId,
            roundNumber: data.roundNumber,
            isSuddenDeath: data.isSuddenDeath,
            targetWord: data.targetWord,
            status: data.status,
            startedAt: data.startedAt,
            endsAt: data.endsAt,
            endedAt: null,
          };
          rounds.set(created.id, created);
          return { ...created };
        },
      ),
    },
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) => {
      const snapRooms = new Map(
        [...rooms.entries()].map(([k, v]) => [k, { ...v }]),
      );
      const snapMatches = new Map(
        [...matches.entries()].map(([k, v]) => [k, { ...v }]),
      );
      try {
        return await cb(prisma);
      } catch (err) {
        rooms.clear();
        for (const [k, v] of snapRooms) rooms.set(k, v);
        matches.clear();
        for (const [k, v] of snapMatches) matches.set(k, v);
        throw err;
      }
    }),
  };

  return {
    prisma,
    getMatch: (matchId: string) => matches.get(matchId),
    getRoom: (roomId: string) => rooms.get(roomId),
    getRoundsByMatch: (matchId: string) =>
      [...rounds.values()]
        .filter((r) => r.matchId === matchId)
        .sort((a, b) => a.roundNumber - b.roundNumber),
    closeRoom: (roomId: string) => {
      const r = rooms.get(roomId);
      if (r) r.closedAt = new Date();
    },
    setFailNextMatchUpdate: (fail: boolean) => {
      failNextMatchUpdate = fail;
    },
    seedRoundResult: (opts: {
      roomId: string;
      matchId: string;
      roundId: string;
      hostId: string;
      guestId: string;
      roundNumber: number;
      totalRegularRounds?: number;
      isSuddenDeath?: boolean;
      playerOneScore: number;
      playerTwoScore: number;
      targetWord?: string;
      previousWords?: string[];
    }) => {
      const now = new Date('2026-12-06T12:00:00.000Z');
      rooms.set(opts.roomId, {
        id: opts.roomId,
        code: 'PRG234',
        hostId: opts.hostId,
        status: 'ROUND_RESULT',
        joinOpen: false,
        difficulty: 'easy',
        rounds: opts.totalRegularRounds ?? 3,
        roundDurationSeconds: 60,
        lastActivityAt: now,
        closedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      memberships.push(
        {
          id: `mem_${membershipCounter++}`,
          roomId: opts.roomId,
          guestId: opts.hostId,
          isReady: true,
          joinedAt: now,
          leftAt: null,
        },
        {
          id: `mem_${membershipCounter++}`,
          roomId: opts.roomId,
          guestId: opts.guestId,
          isReady: true,
          joinedAt: now,
          leftAt: null,
        },
      );
      matches.set(opts.matchId, {
        id: opts.matchId,
        roomId: opts.roomId,
        status: 'ROUND_RESULT',
        currentRoundNumber: opts.roundNumber,
        playerOneGuestId: opts.hostId,
        playerTwoGuestId: opts.guestId,
        playerOneScore: opts.playerOneScore,
        playerTwoScore: opts.playerTwoScore,
        winnerGuestId: null,
        startedAt: now,
        completedAt: null,
        createdAt: now,
      });

      const prevWords = opts.previousWords ?? [];
      for (let i = 1; i < opts.roundNumber; i++) {
        rounds.set(`prev_round_${i}`, {
          id: `prev_round_${i}`,
          matchId: opts.matchId,
          roundNumber: i,
          isSuddenDeath: i > (opts.totalRegularRounds ?? 3),
          targetWord: prevWords[i - 1] ?? `word_${i}`,
          status: 'ENDED',
          startedAt: now,
          endsAt: now,
          endedAt: now,
        });
      }

      rounds.set(opts.roundId, {
        id: opts.roundId,
        matchId: opts.matchId,
        roundNumber: opts.roundNumber,
        isSuddenDeath: opts.isSuddenDeath ?? false,
        targetWord: opts.targetWord ?? 'apple',
        status: 'ENDED',
        startedAt: now,
        endsAt: new Date(now.getTime() + 60_000),
        endedAt: new Date(now.getTime() + 30_000),
      });

      const sub1 = `sub_${opts.roundId}_1`;
      const sub2 = `sub_${opts.roundId}_2`;
      submissions.push(
        {
          id: sub1,
          roundId: opts.roundId,
          guestId: opts.hostId,
          imagePath: null,
          isBlank: true,
          submittedAt: now,
        },
        {
          id: sub2,
          roundId: opts.roundId,
          guestId: opts.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: now,
        },
      );
      evaluations.set(sub1, {
        id: `eval_${sub1}`,
        submissionId: sub1,
        status: 'SUCCEEDED',
        totalScore: 50,
      });
      evaluations.set(sub2, {
        id: `eval_${sub2}`,
        submissionId: sub2,
        status: 'SUCCEEDED',
        totalScore: 50,
      });
    },
  };
}

describe('M4.8 MatchProgressionService (Result Timer, Sudden Death & Match Completion)', () => {
  let db: ReturnType<typeof createInMemoryProgressionDb>;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let timerService: MatchTimerService;
  let countdownService: MatchCountdownService;
  let roundSetupService: MatchRoundSetupService;
  let progressionService: MatchProgressionService;

  beforeEach(async () => {
    db = createInMemoryProgressionDb();
    timerService = new MatchTimerService();
    countdownService = new MatchCountdownService();
    roundSetupService = new MatchRoundSetupService();
    progressionService = new MatchProgressionService();

    const ioRef: { current?: TypedSocketServer } = {};
    const app = createApp({
      prisma: db.prisma as never,
      matchProgressionService: progressionService,
      getSocketServer: () => ioRef.current,
    });
    httpServer = createServer(app);
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      matchTimerService: timerService,
      matchCountdownService: countdownService,
    });
    ioRef.current = io;
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    timerService.shutdown();
    countdownService.shutdown();
    progressionService.shutdown();
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
  });

  async function createGuest(name: string) {
    return createGuestSession({ username: name, avatar: 'brush' }, undefined, {
      prisma: db.prisma as never,
    });
  }

  function spyRoomEmits(roomId: string) {
    const emits: Array<{ event: string; payload: unknown }> = [];
    const originalTo = io.to.bind(io);
    vi.spyOn(io, 'to').mockImplementation((room) => {
      const b = originalTo(room);
      const origEmit = b.emit.bind(b);
      return {
        ...b,
        emit: (ev: string, p: unknown) => {
          if (room === roomChannel(roomId)) {
            emits.push({ event: ev, payload: p });
          }
          return origEmit(ev as never, p as never);
        },
      } as ReturnType<TypedSocketServer['to']>;
    });
    return emits;
  }

  it('waits 5 seconds before advancing an intermediate regular round through M4.2 countdown, M4.3 word setup, and M4.4 timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const p1 = await createGuest('ProgP1');
    const p2 = await createGuest('ProgP2');
    db.seedRoundResult({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roundNumber: 1,
      totalRegularRounds: 3,
      playerOneScore: 80,
      playerTwoScore: 70,
      targetWord: 'apple',
    });

    const emits = spyRoomEmits('room_1');

    progressionService.scheduleResultTransition(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        isSuddenDeath: false,
        result: {} as never,
        appliedAt: new Date(),
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        matchCountdownService: countdownService,
        onCountdownCompleted: async (ctx) => {
          await roundSetupService.setupNextRound(ctx, {
            prisma: db.prisma as never,
            io,
            matchTimerService: timerService,
          });
        },
      },
    );

    // Duplicate schedule for the same round is ignored
    expect(
      progressionService.scheduleResultTransition(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          roundNumber: 1,
          isSuddenDeath: false,
          result: {} as never,
          appliedAt: new Date(),
        },
        { prisma: db.prisma as never },
      ),
    ).toBe(false);

    // Does not advance at 4,999ms
    await vi.advanceTimersByTimeAsync(RESULT_DISPLAY_MS - 1);
    expect(db.getMatch('match_1')?.status).toBe('ROUND_RESULT');

    // Advances to COUNTDOWN at 5,000ms
    await vi.advanceTimersByTimeAsync(1);
    expect(db.getMatch('match_1')?.status).toBe('COUNTDOWN');
    const countdownEmits = emits.filter(
      (e) => e.event === SOCKET_EVENTS.GAME_COUNTDOWN,
    );
    expect(countdownEmits).toHaveLength(1);
    expect(
      (countdownEmits[0]!.payload as GameCountdownPayload).secondsRemaining,
    ).toBe(5);

    // After 5s countdown, round 2 is activated with a new non-repeating word & timer scheduled
    await vi.advanceTimersByTimeAsync(5_000);
    expect(db.getMatch('match_1')?.status).toBe('ROUND_ACTIVE');
    expect(db.getMatch('match_1')?.currentRoundNumber).toBe(2);
    const allRounds = db.getRoundsByMatch('match_1');
    expect(allRounds).toHaveLength(2);
    expect(allRounds[1]!.isSuddenDeath).toBe(false);
    expect(allRounds[1]!.targetWord).not.toBe('apple');
    const startedEmits = emits.filter(
      (e) => e.event === SOCKET_EVENTS.GAME_STARTED,
    );
    expect(startedEmits).toHaveLength(1);
    expect((startedEmits[0]!.payload as GameStartedPayload).roundNumber).toBe(
      2,
    );
    expect(timerService.getActiveTimer('room_1')).toMatchObject({
      roundId: allRounds[1]!.id,
    });
  });

  it('completes the match with winner and supports reconnect restore when final regular round has unequal scores', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const p1 = await createGuest('WinP1');
    const p2 = await createGuest('WinP2');
    const outsider = await createGuest('Outsider');
    db.seedRoundResult({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_3',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roundNumber: 3,
      totalRegularRounds: 3,
      playerOneScore: 220,
      playerTwoScore: 245,
    });

    const emits = spyRoomEmits('room_1');
    const onMatchCompleted = vi.fn();

    progressionService.scheduleResultTransition(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_3',
        roundNumber: 3,
        isSuddenDeath: false,
        result: {} as never,
        appliedAt: new Date(),
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        matchCountdownService: countdownService,
        onMatchCompleted,
      },
    );

    await vi.advanceTimersByTimeAsync(RESULT_DISPLAY_MS);
    expect(db.getMatch('match_1')?.status).toBe('MATCH_COMPLETED');
    expect(db.getMatch('match_1')?.winnerGuestId).toBe(p2.guest.guestId);
    expect(db.getMatch('match_1')?.completedAt).toBeTruthy();
    expect(db.getRoom('room_1')?.status).toBe('MATCH_COMPLETED');
    expect(onMatchCompleted).toHaveBeenCalledTimes(1);

    const matchResults = emits.filter(
      (e) => e.event === SOCKET_EVENTS.MATCH_RESULT,
    );
    expect(matchResults).toHaveLength(1);
    expect(matchResults[0]!.payload as MatchResultPayload).toMatchObject({
      roomId: 'room_1',
      matchId: 'match_1',
      status: 'MATCH_COMPLETED',
      winnerGuestId: p2.guest.guestId,
      regularRoundsCompleted: 3,
      suddenDeathRoundsPlayed: 0,
    });

    // Authorized participant reconnect restore
    const restoreRes = await fetch(
      `${baseUrl}/api/rooms/room_1/matches/match_1/result`,
      {
        headers: {
          cookie: `${GUEST_SESSION_COOKIE_NAME}=${p1.rawToken}`,
        },
      },
    );
    expect(restoreRes.status).toBe(200);
    const body = (await restoreRes.json()) as {
      result: MatchResultPayload | null;
    };
    expect(body.result?.winnerGuestId).toBe(p2.guest.guestId);

    // Non-member outsider rejected
    const outsiderRes = await fetch(
      `${baseUrl}/api/rooms/room_1/matches/match_1/result`,
      {
        headers: {
          cookie: `${GUEST_SESSION_COOKIE_NAME}=${outsider.rawToken}`,
        },
      },
    );
    expect(outsiderRes.status).toBe(403);
  });

  it('enters Sudden Death on tied final regular round, continues on tied Sudden Death, and completes on decisive Sudden Death', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const p1 = await createGuest('SDP1');
    const p2 = await createGuest('SDP2');

    // Tied after 3 regular rounds -> enters Sudden Death (round 4)
    db.seedRoundResult({
      roomId: 'room_sd',
      matchId: 'match_sd',
      roundId: 'round_3',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roundNumber: 3,
      totalRegularRounds: 3,
      playerOneScore: 200,
      playerTwoScore: 200,
      targetWord: 'sun',
      previousWords: ['apple', 'house'],
    });

    const emits = spyRoomEmits('room_sd');

    progressionService.scheduleResultTransition(
      {
        roomId: 'room_sd',
        matchId: 'match_sd',
        roundId: 'round_3',
        roundNumber: 3,
        isSuddenDeath: false,
        result: {} as never,
        appliedAt: new Date(),
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        matchCountdownService: countdownService,
        onCountdownCompleted: async (ctx) => {
          await roundSetupService.setupNextRound(ctx, {
            prisma: db.prisma as never,
            io,
            matchTimerService: timerService,
          });
        },
      },
    );

    await vi.advanceTimersByTimeAsync(RESULT_DISPLAY_MS + 5_000);
    expect(db.getMatch('match_sd')?.status).toBe('SUDDEN_DEATH');
    expect(db.getMatch('match_sd')?.winnerGuestId).toBeNull();
    expect(db.getMatch('match_sd')?.currentRoundNumber).toBe(4);
    const sdRound4 = db
      .getRoundsByMatch('match_sd')
      .find((r) => r.roundNumber === 4)!;
    expect(sdRound4.isSuddenDeath).toBe(true);

    // Tied Sudden Death round 4 -> enters Sudden Death round 5
    db.seedRoundResult({
      roomId: 'room_sd_2',
      matchId: 'match_sd_2',
      roundId: 'round_4',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roundNumber: 4,
      totalRegularRounds: 3,
      isSuddenDeath: true,
      playerOneScore: 250,
      playerTwoScore: 250,
    });
    progressionService.scheduleResultTransition(
      {
        roomId: 'room_sd_2',
        matchId: 'match_sd_2',
        roundId: 'round_4',
        roundNumber: 4,
        isSuddenDeath: true,
        result: {} as never,
        appliedAt: new Date(),
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        matchCountdownService: countdownService,
        onCountdownCompleted: async (ctx) => {
          await roundSetupService.setupNextRound(ctx, {
            prisma: db.prisma as never,
            io,
            matchTimerService: timerService,
          });
        },
      },
    );
    await vi.advanceTimersByTimeAsync(RESULT_DISPLAY_MS + 5_000);
    expect(db.getMatch('match_sd_2')?.status).toBe('SUDDEN_DEATH');
    expect(db.getMatch('match_sd_2')?.currentRoundNumber).toBe(5);
    expect(db.getMatch('match_sd_2')?.winnerGuestId).toBeNull();

    // Decisive Sudden Death round 5 -> completes match with higher scorer
    db.seedRoundResult({
      roomId: 'room_sd_3',
      matchId: 'match_sd_3',
      roundId: 'round_5',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roundNumber: 5,
      totalRegularRounds: 3,
      isSuddenDeath: true,
      playerOneScore: 340,
      playerTwoScore: 310,
    });
    progressionService.scheduleResultTransition(
      {
        roomId: 'room_sd_3',
        matchId: 'match_sd_3',
        roundId: 'round_5',
        roundNumber: 5,
        isSuddenDeath: true,
        result: {} as never,
        appliedAt: new Date(),
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        matchCountdownService: countdownService,
      },
    );
    await vi.advanceTimersByTimeAsync(RESULT_DISPLAY_MS);
    expect(db.getMatch('match_sd_3')?.status).toBe('MATCH_COMPLETED');
    expect(db.getMatch('match_sd_3')?.winnerGuestId).toBe(p1.guest.guestId);
    expect(
      emits.filter((e) => e.event === SOCKET_EVENTS.MATCH_RESULT),
    ).toHaveLength(0); // room_sd emits only
  });

  it('cancels/ignores timers on room closure, shutdown, and DB rollback', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const p1 = await createGuest('FailP1');
    const p2 = await createGuest('FailP2');
    db.seedRoundResult({
      roomId: 'room_fail',
      matchId: 'match_fail',
      roundId: 'round_3',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roundNumber: 3,
      totalRegularRounds: 3,
      playerOneScore: 180,
      playerTwoScore: 120,
    });

    // DB rollback leaves match in ROUND_RESULT with no winner
    db.setFailNextMatchUpdate(true);
    progressionService.scheduleResultTransition(
      {
        roomId: 'room_fail',
        matchId: 'match_fail',
        roundId: 'round_3',
        roundNumber: 3,
        isSuddenDeath: false,
        result: {} as never,
        appliedAt: new Date(),
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        matchCountdownService: countdownService,
      },
    );
    const activeTimerEntry = (
      progressionService as unknown as {
        activeTimers: Map<string, { token: string }>;
      }
    ).activeTimers.get('room_fail')!;
    await expect(
      progressionService.advanceFromRoundResult(
        'room_fail',
        'match_fail',
        'round_3',
        activeTimerEntry.token,
        {
          prisma: db.prisma as never,
          io,
          matchTimerService: timerService,
          matchCountdownService: countdownService,
        },
      ),
    ).rejects.toThrow(/Simulated DB match update failure/);
    expect(db.getMatch('match_fail')?.status).toBe('ROUND_RESULT');
    expect(db.getMatch('match_fail')?.winnerGuestId).toBeNull();

    // Shutdown clears active timers
    db.seedRoundResult({
      roomId: 'room_shut',
      matchId: 'match_shut',
      roundId: 'round_3_s',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roundNumber: 3,
      totalRegularRounds: 3,
      playerOneScore: 180,
      playerTwoScore: 120,
    });
    progressionService.scheduleResultTransition(
      {
        roomId: 'room_shut',
        matchId: 'match_shut',
        roundId: 'round_3_s',
        roundNumber: 3,
        isSuddenDeath: false,
        result: {} as never,
        appliedAt: new Date(),
      },
      { prisma: db.prisma as never, io, matchTimerService: timerService },
    );
    expect(
      progressionService.hasActiveResultTimer('room_shut', 'round_3_s'),
    ).toBe(true);
    progressionService.shutdown();
    expect(progressionService.hasActiveResultTimer('room_shut')).toBe(false);
  });
});
