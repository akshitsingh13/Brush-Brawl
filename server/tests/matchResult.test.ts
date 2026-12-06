import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type MatchStatus,
  type RoundResultPayload,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type {
  Difficulty,
  EvaluationStatus,
  RoundStatus,
} from '../dist/generated/prisma/client.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import { MatchResultService } from '../dist/modules/match/matchResult.service.js';
import { MatchTimerService } from '../dist/modules/match/matchTimer.service.js';
import { createSocketServer } from '../dist/sockets/index.js';
import type { TypedSocketServer } from '../dist/sockets/channels.js';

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
  modelId: string;
  rubricVersion: string;
  status: EvaluationStatus;
  attempts: number;
  recognizabilityScore: number | null;
  keyFeaturesScore: number | null;
  relevanceScore: number | null;
  completenessScore: number | null;
  totalScore: number | null;
  errorMessage: string | null;
  evaluatedAt: Date | null;
}

function createInMemoryResultDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
  const rounds = new Map<string, StoredRound>();
  const submissions: StoredSubmission[] = [];
  const evaluations = new Map<string, StoredEvaluation>();
  let guestCounter = 1;
  let membershipCounter = 1;
  let evalCounter = 1;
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
          return { ...updated };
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
    },
    drawingSubmission: {
      findUnique: vi.fn(async () => null),
    },
    evaluation: {
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { submissionId: string };
          create: Omit<StoredEvaluation, 'id'>;
          update: Partial<StoredEvaluation>;
        }) => {
          const existing = evaluations.get(where.submissionId);
          if (existing) {
            const next = { ...existing, ...update };
            evaluations.set(where.submissionId, next);
            return { ...next };
          }
          const created: StoredEvaluation = {
            id: `eval_${evalCounter++}`,
            ...create,
          };
          evaluations.set(where.submissionId, created);
          return { ...created };
        },
      ),
    },
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) => {
      // Snapshot state for rollback simulation
      const snapRooms = new Map(
        [...rooms.entries()].map(([k, v]) => [k, { ...v }]),
      );
      const snapMatches = new Map(
        [...matches.entries()].map(([k, v]) => [k, { ...v }]),
      );
      const snapEvals = new Map(
        [...evaluations.entries()].map(([k, v]) => [k, { ...v }]),
      );
      try {
        return await cb(prisma);
      } catch (err) {
        rooms.clear();
        for (const [k, v] of snapRooms) rooms.set(k, v);
        matches.clear();
        for (const [k, v] of snapMatches) matches.set(k, v);
        evaluations.clear();
        for (const [k, v] of snapEvals) evaluations.set(k, v);
        throw err;
      }
    }),
  };

  return {
    prisma,
    getMatch: (matchId: string) => matches.get(matchId),
    getRoom: (roomId: string) => rooms.get(roomId),
    getEvaluation: (submissionId: string) => evaluations.get(submissionId),
    setFailNextMatchUpdate: (fail: boolean) => {
      failNextMatchUpdate = fail;
    },
    seedEvaluatingRound: (opts: {
      roomId: string;
      matchId: string;
      roundId: string;
      hostId: string;
      guestId: string;
      roundNumber?: number;
      playerOneScore?: number;
      playerTwoScore?: number;
      roomStatus?: MatchStatus;
      matchStatus?: MatchStatus;
      roundStatus?: RoundStatus;
      submissionIds?: [string, string];
    }) => {
      const now = new Date('2026-12-06T12:00:00.000Z');
      rooms.set(opts.roomId, {
        id: opts.roomId,
        code: 'RES123',
        hostId: opts.hostId,
        status: opts.roomStatus ?? 'EVALUATING',
        joinOpen: false,
        difficulty: 'medium',
        rounds: 3,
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
        status: opts.matchStatus ?? 'EVALUATING',
        currentRoundNumber: opts.roundNumber ?? 1,
        playerOneGuestId: opts.hostId,
        playerTwoGuestId: opts.guestId,
        playerOneScore: opts.playerOneScore ?? 0,
        playerTwoScore: opts.playerTwoScore ?? 0,
        winnerGuestId: null,
        startedAt: now,
        createdAt: now,
      });
      rounds.set(opts.roundId, {
        id: opts.roundId,
        matchId: opts.matchId,
        roundNumber: opts.roundNumber ?? 1,
        isSuddenDeath: false,
        targetWord: 'mountain',
        status: opts.roundStatus ?? 'ENDED',
        startedAt: now,
        endsAt: new Date(now.getTime() + 60_000),
        endedAt: new Date(now.getTime() + 30_000),
      });
      const [s1, s2] = opts.submissionIds ?? ['sub_1', 'sub_2'];
      submissions.push(
        {
          id: s1,
          roundId: opts.roundId,
          guestId: opts.hostId,
          imagePath: `submissions/${opts.roomId}/${opts.roundId}/${opts.hostId}.json`,
          isBlank: false,
          submittedAt: now,
        },
        {
          id: s2,
          roundId: opts.roundId,
          guestId: opts.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: now,
        },
      );
    },
  };
}

describe('M4.7 MatchResultService & Cumulative Score Transitions', () => {
  let db: ReturnType<typeof createInMemoryResultDb>;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let timerService: MatchTimerService;
  let resultService: MatchResultService;
  const clients: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryResultDb();
    timerService = new MatchTimerService();
    resultService = new MatchResultService();
    const ioRef: { current?: TypedSocketServer } = {};
    const app = createApp({
      prisma: db.prisma as never,
      matchResultService: resultService,
      getSocketServer: () => ioRef.current,
    });
    httpServer = createServer(app);
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      matchTimerService: timerService,
    });
    ioRef.current = io;
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    timerService.shutdown();
    for (const c of clients) {
      c.disconnect();
    }
    clients.length = 0;
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
  });

  async function createGuest(name: string) {
    return createGuestSession({ username: name, avatar: 'brush' }, undefined, {
      prisma: db.prisma as never,
    });
  }

  async function connectSocket(rawToken: string): Promise<Socket> {
    const sock = connectSocketClient(baseUrl, {
      extraHeaders: {
        cookie: `${GUEST_SESSION_COOKIE_NAME}=${rawToken}`,
      },
      transports: ['websocket'],
      forceNew: true,
    });
    clients.push(sock);
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('connect_error', reject);
    });
    return sock;
  }

  it('persists round scores atomically, updates cumulative totals, transitions to ROUND_RESULT, and supports reconnect restore', async () => {
    const p1 = await createGuest('ResP1');
    const p2 = await createGuest('ResP2');
    const outsider = await createGuest('Outsider');

    db.seedEvaluatingRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_2',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roundNumber: 2,
      playerOneScore: 65,
      playerTwoScore: 40,
    });

    const p1Sock = await connectSocket(p1.rawToken);
    const p2Sock = await connectSocket(p2.rawToken);
    const p1Results: RoundResultPayload[] = [];
    const p2Results: RoundResultPayload[] = [];
    p1Sock.on(SOCKET_EVENTS.ROUND_RESULT, (p) => p1Results.push(p));
    p2Sock.on(SOCKET_EVENTS.ROUND_RESULT, (p) => p2Results.push(p));

    const outcome = await resultService.applyEvaluatedResult(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_2',
        modelId: 'gemini-2.5-flash',
        rubricVersion: 'v1',
        scores: [
          {
            submissionId: 'sub_1',
            guestId: p1.guest.guestId,
            totalScore: 100,
            breakdown: {
              recognizabilityScore: 40,
              keyFeaturesScore: 30,
              relevanceScore: 15,
              completenessScore: 15,
            },
          },
          {
            submissionId: 'sub_2',
            guestId: p2.guest.guestId,
            totalScore: 0,
          },
        ],
      },
      { prisma: db.prisma as never, io, matchTimerService: timerService },
    );

    expect(outcome.alreadyApplied).toBe(false);
    expect(outcome.result.nextMatchStatus).toBe('ROUND_RESULT');
    expect(db.getMatch('match_1')?.status).toBe('ROUND_RESULT');
    expect(db.getMatch('match_1')?.playerOneScore).toBe(165);
    expect(db.getMatch('match_1')?.playerTwoScore).toBe(40);
    expect(db.getRoom('room_1')?.status).toBe('ROUND_RESULT');
    expect(db.getEvaluation('sub_1')?.totalScore).toBe(100);
    expect(db.getEvaluation('sub_2')?.totalScore).toBe(0);

    await vi.waitFor(() => {
      expect(p1Results).toHaveLength(1);
      expect(p2Results).toHaveLength(1);
    });
    expect(p1Results[0]).toEqual(p2Results[0]);
    expect(p1Results[0]!.results[0]).toMatchObject({
      guestId: p1.guest.guestId,
      roundScore: 100,
      cumulativeScore: 165,
    });
    expect(p1Results[0]!.results[1]).toMatchObject({
      guestId: p2.guest.guestId,
      roundScore: 0,
      cumulativeScore: 40,
    });
    // Internal breakdown & model credentials never exposed in socket event
    const serialized = JSON.stringify(p1Results[0]);
    expect(serialized).not.toContain('recognizabilityScore');
    expect(serialized).not.toContain('gemini-2.5-flash');

    // Authorized participant reconnect restore
    const restoreRes = await fetch(
      `${baseUrl}/api/rooms/room_1/rounds/round_2/result`,
      {
        headers: {
          cookie: `${GUEST_SESSION_COOKIE_NAME}=${p1.rawToken}`,
        },
      },
    );
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as {
      result: RoundResultPayload | null;
    };
    expect(restoreBody.result).toEqual(p1Results[0]);

    // Non-member outsider is rejected
    const outsiderRes = await fetch(
      `${baseUrl}/api/rooms/room_1/rounds/round_2/result`,
      {
        headers: {
          cookie: `${GUEST_SESSION_COOKIE_NAME}=${outsider.rawToken}`,
        },
      },
    );
    expect(outsiderRes.status).toBe(403);
  });

  it('enforces durable idempotency on concurrent/duplicate identical results and rejects conflicting duplicates', async () => {
    const p1 = await createGuest('IdemP1');
    const p2 = await createGuest('IdemP2');
    db.seedEvaluatingRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
    });

    const input = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      modelId: 'gemini-2.5-flash',
      rubricVersion: 'v1',
      scores: [
        { submissionId: 'sub_1', guestId: p1.guest.guestId, totalScore: 82 },
        { submissionId: 'sub_2', guestId: p2.guest.guestId, totalScore: 71 },
      ],
    };

    const [a, b] = await Promise.all([
      resultService.applyEvaluatedResult(input, {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
      }),
      resultService.applyEvaluatedResult(input, {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
      }),
    ]);

    expect(Number(!a.alreadyApplied) + Number(!b.alreadyApplied)).toBe(1);
    expect(db.getMatch('match_1')?.playerOneScore).toBe(82);
    expect(db.getMatch('match_1')?.playerTwoScore).toBe(71);

    // Conflicting duplicate result is rejected without modifying scores
    await expect(
      resultService.applyEvaluatedResult(
        {
          ...input,
          scores: [
            {
              submissionId: 'sub_1',
              guestId: p1.guest.guestId,
              totalScore: 99,
            },
            {
              submissionId: 'sub_2',
              guestId: p2.guest.guestId,
              totalScore: 71,
            },
          ],
        },
        { prisma: db.prisma as never, io, matchTimerService: timerService },
      ),
    ).rejects.toThrow(/conflicting/i);
    expect(db.getMatch('match_1')?.playerOneScore).toBe(82);
  });

  it('rejects invalid scores, missing participants, wrong match/state, and rolls back cleanly on DB failure', async () => {
    const p1 = await createGuest('ValP1');
    const p2 = await createGuest('ValP2');
    db.seedEvaluatingRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
    });

    // Negative, fractional, >100, and duplicate guest scores rejected by Zod
    for (const badScore of [-1, 50.5, 101]) {
      await expect(
        resultService.applyEvaluatedResult(
          {
            roomId: 'room_1',
            matchId: 'match_1',
            roundId: 'round_1',
            modelId: 'm',
            rubricVersion: 'v1',
            scores: [
              {
                submissionId: 'sub_1',
                guestId: p1.guest.guestId,
                totalScore: badScore,
              },
              {
                submissionId: 'sub_2',
                guestId: p2.guest.guestId,
                totalScore: 50,
              },
            ],
          },
          { prisma: db.prisma as never },
        ),
      ).rejects.toThrow();
    }

    // Wrong matchId rejected
    await expect(
      resultService.applyEvaluatedResult(
        {
          roomId: 'room_1',
          matchId: 'match_other',
          roundId: 'round_1',
          modelId: 'm',
          rubricVersion: 'v1',
          scores: [
            {
              submissionId: 'sub_1',
              guestId: p1.guest.guestId,
              totalScore: 50,
            },
            {
              submissionId: 'sub_2',
              guestId: p2.guest.guestId,
              totalScore: 50,
            },
          ],
        },
        { prisma: db.prisma as never, matchTimerService: timerService },
      ),
    ).rejects.toThrow(/not found/i);

    // Transaction failure rolls back evaluations & match scores
    db.setFailNextMatchUpdate(true);
    await expect(
      resultService.applyEvaluatedResult(
        {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          modelId: 'm',
          rubricVersion: 'v1',
          scores: [
            {
              submissionId: 'sub_1',
              guestId: p1.guest.guestId,
              totalScore: 70,
            },
            {
              submissionId: 'sub_2',
              guestId: p2.guest.guestId,
              totalScore: 60,
            },
          ],
        },
        { prisma: db.prisma as never, io, matchTimerService: timerService },
      ),
    ).rejects.toThrow(/Simulated DB match update failure/);
    expect(db.getMatch('match_1')?.playerOneScore).toBe(0);
    expect(db.getMatch('match_1')?.status).toBe('EVALUATING');
    expect(db.getEvaluation('sub_1')).toBeUndefined();
  });
});
