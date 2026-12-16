import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type DrawingOperation,
  type MatchStatus,
  type RoundRevealPayload,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../dist/app.js';
import type {
  Difficulty,
  RoundStatus,
} from '../dist/generated/prisma/client.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import {
  type DrawingJudge,
  type EvaluationResultInput,
} from '../dist/modules/ai-judge/judge.contract.js';
import type { MatchResultService } from '../dist/modules/match/matchResult.service.js';
import {
  MatchRevealService,
  type EvaluationHandoffContext,
} from '../dist/modules/match/matchReveal.service.js';
import { MatchTimerService } from '../dist/modules/match/matchTimer.service.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';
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

function makeStrokeOp(sequence: number): DrawingOperation {
  return {
    type: 'stroke',
    sequence,
    tool: 'brush',
    color: '#223344',
    size: 6,
    opacity: 100,
    points: [
      { x: 0.2, y: 0.2 },
      { x: 0.7, y: 0.7 },
    ],
  };
}

function createInMemoryRevealDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
  const rounds = new Map<string, StoredRound>();
  const submissions: StoredSubmission[] = [];
  const evaluations = new Map<string, Record<string, unknown>>();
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
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; revealedAt?: Date | null };
          data: { revealedAt?: Date | null };
        }) => {
          const round = rounds.get(where.id) as
            | (Record<string, unknown> & { revealedAt?: Date | null })
            | undefined;
          if (!round) return { count: 0 };
          if (where.revealedAt === null && round.revealedAt != null) {
            return { count: 0 };
          }
          if (data.revealedAt !== undefined) {
            round.revealedAt = data.revealedAt;
          }
          return { count: 1 };
        },
      ),
    },
    drawingSubmission: {
      findUnique: vi.fn(async () => null),
    },
    evaluation: {
      createMany: vi.fn(
        async ({ data }: { data: Array<Record<string, unknown>> }) => {
          let count = 0;
          for (const item of data) {
            const subId = item.submissionId as string;
            if (!evaluations.has(subId)) {
              evaluations.set(subId, { id: `eval_${subId}`, ...item });
              count++;
            }
          }
          return { count };
        },
      ),
      findMany: vi.fn(
        async ({ where }: { where: { submissionId: { in: string[] } } }) =>
          where.submissionId.in
            .map((id) => evaluations.get(id))
            .filter(Boolean),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { submissionId: string } }) =>
          evaluations.get(where.submissionId) ?? null,
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const row = evaluations.get(where.submissionId as string);
          if (!row) return { count: 0 };
          if (where.status && row.status !== where.status) return { count: 0 };
          if (where.attemptToken && row.attemptToken !== where.attemptToken)
            return { count: 0 };
          Object.assign(row, {
            ...data,
            attempts:
              typeof data.attempts === 'object' &&
              data.attempts !== null &&
              'increment' in data.attempts
                ? (row.attempts as number) +
                  (data.attempts as { increment: number }).increment
                : row.attempts,
          });
          return { count: 1 };
        },
      ),
    },
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) =>
      cb(prisma),
    ),
  };

  return {
    prisma,
    getMatch: (matchId: string) => matches.get(matchId),
    closeRoom: (roomId: string) => {
      const r = rooms.get(roomId);
      if (r) {
        r.closedAt = new Date();
      }
    },
    seedEvaluatingRound: (opts: {
      roomId: string;
      matchId: string;
      roundId: string;
      hostId: string;
      guestId: string;
      submissions: StoredSubmission[];
      roomStatus?: MatchStatus;
      matchStatus?: MatchStatus;
      roundStatus?: RoundStatus;
    }) => {
      const now = new Date('2026-12-06T12:00:00.000Z');
      rooms.set(opts.roomId, {
        id: opts.roomId,
        code: 'REV123',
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
        currentRoundNumber: 1,
        playerOneGuestId: opts.hostId,
        playerTwoGuestId: opts.guestId,
        playerOneScore: 0,
        playerTwoScore: 0,
        winnerGuestId: null,
        startedAt: now,
        createdAt: now,
      });
      rounds.set(opts.roundId, {
        id: opts.roundId,
        matchId: opts.matchId,
        roundNumber: 1,
        isSuddenDeath: false,
        targetWord: 'mountain',
        status: opts.roundStatus ?? 'ENDED',
        startedAt: now,
        endsAt: new Date(now.getTime() + 60_000),
        endedAt: new Date(now.getTime() + 30_000),
      });
      for (const s of opts.submissions) {
        submissions.push({ ...s });
      }
    },
  };
}

describe('M4.6 MatchRevealService & Authorized Artifact Retrieval', () => {
  let db: ReturnType<typeof createInMemoryRevealDb>;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let timerService: MatchTimerService;
  let artifactStore: InMemorySubmissionArtifactStore;
  let revealService: MatchRevealService;
  const clients: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryRevealDb();
    timerService = new MatchTimerService();
    artifactStore = new InMemorySubmissionArtifactStore();
    revealService = new MatchRevealService();
    const ioRef: { current?: TypedSocketServer } = {};
    const app = createApp({
      prisma: db.prisma as never,
      matchRevealService: revealService,
      submissionArtifactStore: artifactStore,
      getSocketServer: () => ioRef.current,
    });
    httpServer = createServer(app);
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      matchTimerService: timerService,
      submissionArtifactStore: artifactStore,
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
    revealService.shutdown();
    artifactStore.clearAll();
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

  it('reveals both secured drawings together once, invokes M5 handoff, and serves authorized private artifacts only to room participants', async () => {
    const p1 = await createGuest('RevP1');
    const p2 = await createGuest('RevP2');
    const outsider = await createGuest('Outsider');

    const { imagePath: p1Path } = await artifactStore.saveCanonicalDrawing({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      guestId: p1.guest.guestId,
      operations: [makeStrokeOp(0)],
    });

    db.seedEvaluatingRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      submissions: [
        {
          id: 'sub_1',
          roundId: 'round_1',
          guestId: p1.guest.guestId,
          imagePath: p1Path,
          isBlank: false,
          submittedAt: new Date('2026-12-06T12:00:20.000Z'),
        },
        {
          id: 'sub_2',
          roundId: 'round_1',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date('2026-12-06T12:00:25.000Z'),
        },
      ],
    });

    const p1Sock = await connectSocket(p1.rawToken);
    const p2Sock = await connectSocket(p2.rawToken);
    const p1Reveals: RoundRevealPayload[] = [];
    const p2Reveals: RoundRevealPayload[] = [];
    p1Sock.on(SOCKET_EVENTS.ROUND_REVEAL, (p) => p1Reveals.push(p));
    p2Sock.on(SOCKET_EVENTS.ROUND_REVEAL, (p) => p2Reveals.push(p));

    // Before reveal: artifact retrieval is rejected
    const preRevealRes = await fetch(
      `${baseUrl}/api/rooms/room_1/rounds/round_1/submissions/sub_1/artifact`,
      {
        headers: {
          cookie: `${GUEST_SESSION_COOKIE_NAME}=${p1.rawToken}`,
        },
      },
    );
    expect(preRevealRes.status).toBe(409);

    const handoffs: EvaluationHandoffContext[] = [];
    const [rA, rB] = await Promise.all([
      revealService.revealRound(
        { roomId: 'room_1', matchId: 'match_1', roundId: 'round_1' },
        {
          prisma: db.prisma as never,
          io,
          matchTimerService: timerService,
          artifactStore,
          onRevealCompleted: (ctx) => {
            handoffs.push(ctx);
          },
        },
      ),
      revealService.revealRound(
        { roomId: 'room_1', matchId: 'match_1', roundId: 'round_1' },
        {
          prisma: db.prisma as never,
          io,
          matchTimerService: timerService,
          artifactStore,
          onRevealCompleted: (ctx) => {
            handoffs.push(ctx);
          },
        },
      ),
    ]);

    expect(
      Number(rA?.alreadyRevealed === false) +
        Number(rB?.alreadyRevealed === false),
    ).toBe(1);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]!.targetWord).toBe('mountain');
    expect(handoffs[0]!.submissions[0].imagePath).toBe(p1Path);
    expect(handoffs[0]!.submissions[1].isBlank).toBe(true);

    // Match remains EVALUATING; no scores modified
    expect(db.getMatch('match_1')?.status).toBe('EVALUATING');
    expect(db.getMatch('match_1')?.playerOneScore).toBe(0);
    expect(db.getMatch('match_1')?.playerTwoScore).toBe(0);

    await vi.waitFor(() => {
      expect(p1Reveals).toHaveLength(1);
      expect(p2Reveals).toHaveLength(1);
    });
    expect(p1Reveals[0]).toEqual(p2Reveals[0]);
    expect(p1Reveals[0]!.drawings).toHaveLength(2);
    expect(p1Reveals[0]!.drawings[0]).toMatchObject({
      guestId: p1.guest.guestId,
      submissionId: 'sub_1',
      isBlank: false,
      artifactRef: 'sub_1',
    });
    expect(p1Reveals[0]!.drawings[1]).toMatchObject({
      guestId: p2.guest.guestId,
      submissionId: 'sub_2',
      isBlank: true,
      artifactRef: null,
    });
    // Ensure internal imagePath is never leaked in socket payload
    const serialized = JSON.stringify(p1Reveals[0]);
    expect(serialized).not.toContain('submissions/');

    // Authorized participant can retrieve both artifacts and reconnect reveal state
    const artifactRes = await fetch(
      `${baseUrl}/api/rooms/room_1/rounds/round_1/submissions/sub_1/artifact`,
      {
        headers: {
          cookie: `${GUEST_SESSION_COOKIE_NAME}=${p2.rawToken}`,
        },
      },
    );
    expect(artifactRes.status).toBe(200);
    const artifactBody = (await artifactRes.json()) as {
      operations: DrawingOperation[];
      guestId: string;
    };
    expect(artifactBody.guestId).toBe(p1.guest.guestId);
    expect(artifactBody.operations).toHaveLength(1);

    const reconnectRes = await fetch(
      `${baseUrl}/api/rooms/room_1/rounds/round_1/reveal`,
      {
        headers: {
          cookie: `${GUEST_SESSION_COOKIE_NAME}=${p1.rawToken}`,
        },
      },
    );
    expect(reconnectRes.status).toBe(200);
    const reconnectBody = (await reconnectRes.json()) as {
      reveal: RoundRevealPayload | null;
    };
    expect(reconnectBody.reveal).toEqual(p1Reveals[0]);

    // Non-member outsider is rejected
    const outsiderRes = await fetch(
      `${baseUrl}/api/rooms/room_1/rounds/round_1/submissions/sub_1/artifact`,
      {
        headers: {
          cookie: `${GUEST_SESSION_COOKIE_NAME}=${outsider.rawToken}`,
        },
      },
    );
    expect(outsiderRes.status).toBe(403);
  });

  it('rejects reveal and emits nothing when a submission or artifact is missing, or when the room is closed', async () => {
    const p1 = await createGuest('FailP1');
    const p2 = await createGuest('FailP2');

    // Case 1: Only one submission exists
    db.seedEvaluatingRound({
      roomId: 'room_missing_sub',
      matchId: 'match_missing_sub',
      roundId: 'round_missing_sub',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      submissions: [
        {
          id: 'sub_only',
          roundId: 'round_missing_sub',
          guestId: p1.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date(),
        },
      ],
    });

    await expect(
      revealService.revealRound(
        {
          roomId: 'room_missing_sub',
          matchId: 'match_missing_sub',
          roundId: 'round_missing_sub',
        },
        {
          prisma: db.prisma as never,
          io,
          matchTimerService: timerService,
          artifactStore,
        },
      ),
    ).rejects.toThrow(/both player submissions/i);
    expect(revealService.hasRevealedRound('round_missing_sub')).toBe(false);

    // Case 2: Non-blank submission has missing artifact in store -> no partial reveal
    db.seedEvaluatingRound({
      roomId: 'room_missing_art',
      matchId: 'match_missing_art',
      roundId: 'round_missing_art',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      submissions: [
        {
          id: 'sub_a',
          roundId: 'round_missing_art',
          guestId: p1.guest.guestId,
          imagePath:
            'submissions/room_missing_art/round_missing_art/missing.json',
          isBlank: false,
          submittedAt: new Date(),
        },
        {
          id: 'sub_b',
          roundId: 'round_missing_art',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date(),
        },
      ],
    });

    const emitSpy = vi.spyOn(io, 'to');
    await expect(
      revealService.revealRound(
        {
          roomId: 'room_missing_art',
          matchId: 'match_missing_art',
          roundId: 'round_missing_art',
        },
        {
          prisma: db.prisma as never,
          io,
          matchTimerService: timerService,
          artifactStore,
        },
      ),
    ).rejects.toThrow(/missing or unreadable/i);
    expect(emitSpy).not.toHaveBeenCalled();
    expect(revealService.hasRevealedRound('round_missing_art')).toBe(false);

    // Case 3: Closed room prevents late reveal
    db.closeRoom('room_missing_art');
    await expect(
      revealService.revealRound(
        {
          roomId: 'room_missing_art',
          matchId: 'match_missing_art',
          roundId: 'round_missing_art',
        },
        {
          prisma: db.prisma as never,
          io,
          matchTimerService: timerService,
          artifactStore,
        },
      ),
    ).rejects.toThrow(/room not found/i);
  });

  it('invokes DrawingJudge when supplied without onRevealCompleted, preserves onRevealCompleted priority, and propagates judge errors', async () => {
    const p1 = await createGuest('JudgeRevealP1');
    const p2 = await createGuest('JudgeRevealP2');

    // 1. Neither onRevealCompleted nor drawingJudge configured -> M4.6 reveal only
    db.seedEvaluatingRound({
      roomId: 'room_j_none',
      matchId: 'match_j_none',
      roundId: 'round_j_none',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      submissions: [
        {
          id: 'sub_j_none_1',
          roundId: 'round_j_none',
          guestId: p1.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date('2026-12-06T12:00:55.000Z'),
        },
        {
          id: 'sub_j_none_2',
          roundId: 'round_j_none',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date('2026-12-06T12:00:56.000Z'),
        },
      ],
    });
    const noneRes = await revealService.revealRound(
      {
        roomId: 'room_j_none',
        matchId: 'match_j_none',
        roundId: 'round_j_none',
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        artifactStore,
      },
    );
    expect(noneRes?.alreadyRevealed).toBe(false);
    expect(db.getMatch('match_j_none')?.status).toBe('EVALUATING');

    // 2. DrawingJudge supplied without onRevealCompleted -> judge + applyEvaluatedResult invoked without extra judge deps
    db.seedEvaluatingRound({
      roomId: 'room_j_only',
      matchId: 'match_j_only',
      roundId: 'round_j_only',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      submissions: [
        {
          id: 'sub_j_only_1',
          roundId: 'round_j_only',
          guestId: p1.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date('2026-12-06T12:00:55.000Z'),
        },
        {
          id: 'sub_j_only_2',
          roundId: 'round_j_only',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date('2026-12-06T12:00:56.000Z'),
        },
      ],
    });
    const expectedResult: EvaluationResultInput = {
      roomId: 'room_j_only',
      matchId: 'match_j_only',
      roundId: 'round_j_only',
      modelId: 'test-model',
      rubricVersion: 'v1',
      scores: [
        {
          submissionId: 'sub_j_only_1',
          guestId: p1.guest.guestId,
          totalScore: 0,
        },
        {
          submissionId: 'sub_j_only_2',
          guestId: p2.guest.guestId,
          totalScore: 0,
        },
      ],
    };
    const judge: DrawingJudge = {
      modelId: 'test-model',
      rubricVersion: 'v1',
      evaluateSubmission: vi.fn(),
      evaluateRound: vi.fn(async () => expectedResult),
    };
    const applyEvaluatedResult = vi.fn(async () => null);
    const mockResultService = {
      applyEvaluatedResult,
    } as unknown as MatchResultService;

    await revealService.revealRound(
      {
        roomId: 'room_j_only',
        matchId: 'match_j_only',
        roundId: 'round_j_only',
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        artifactStore,
        drawingJudge: judge,
        matchResultService: mockResultService,
      },
    );
    expect(judge.evaluateSubmission).not.toHaveBeenCalled();
    expect(applyEvaluatedResult).toHaveBeenCalledTimes(1);
    const passedResultDeps = applyEvaluatedResult.mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect('drawingJudge' in passedResultDeps).toBe(false);
    expect('matchResultService' in passedResultDeps).toBe(false);

    // 3. Both onRevealCompleted and drawingJudge supplied -> onRevealCompleted takes priority
    db.seedEvaluatingRound({
      roomId: 'room_j_prio',
      matchId: 'match_j_prio',
      roundId: 'round_j_prio',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      submissions: [
        {
          id: 'sub_j_prio_1',
          roundId: 'round_j_prio',
          guestId: p1.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date('2026-12-06T12:00:55.000Z'),
        },
        {
          id: 'sub_j_prio_2',
          roundId: 'round_j_prio',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date('2026-12-06T12:00:56.000Z'),
        },
      ],
    });
    const prioJudge: DrawingJudge = {
      modelId: 'test-model',
      rubricVersion: 'v1',
      evaluateSubmission: vi.fn(),
      evaluateRound: vi.fn(async () => expectedResult),
    };
    const onRevealCompleted = vi.fn();
    await revealService.revealRound(
      {
        roomId: 'room_j_prio',
        matchId: 'match_j_prio',
        roundId: 'round_j_prio',
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        artifactStore,
        drawingJudge: prioJudge,
        onRevealCompleted,
      },
    );
    expect(onRevealCompleted).toHaveBeenCalledTimes(1);
    expect(prioJudge.evaluateRound).not.toHaveBeenCalled();

    // 4. Judge failure persists FAILED without calling applyEvaluatedResult
    const savedErrArtifact = await artifactStore.saveCanonicalDrawing({
      roomId: 'room_j_err',
      matchId: 'match_j_err',
      roundId: 'round_j_err',
      guestId: p1.guest.guestId,
      operations: [
        {
          sequence: 1,
          type: 'stroke',
          tool: 'brush',
          color: '#1F2937',
          size: 6,
          opacity: 1,
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.4, y: 0.5 },
          ],
        },
      ],
    });
    db.seedEvaluatingRound({
      roomId: 'room_j_err',
      matchId: 'match_j_err',
      roundId: 'round_j_err',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      submissions: [
        {
          id: 'sub_j_err_1',
          roundId: 'round_j_err',
          guestId: p1.guest.guestId,
          imagePath: savedErrArtifact.imagePath,
          isBlank: false,
          submittedAt: new Date('2026-12-06T12:00:55.000Z'),
        },
        {
          id: 'sub_j_err_2',
          roundId: 'round_j_err',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date('2026-12-06T12:00:56.000Z'),
        },
      ],
    });
    const failingJudge: DrawingJudge = {
      modelId: 'test-model',
      rubricVersion: 'v1',
      evaluateSubmission: vi.fn(async () => {
        throw new Error('Provider offline');
      }),
      evaluateRound: vi.fn(),
    };
    const errApply = vi.fn(async () => null);
    await revealService.revealRound(
      {
        roomId: 'room_j_err',
        matchId: 'match_j_err',
        roundId: 'round_j_err',
      },
      {
        prisma: db.prisma as never,
        io,
        matchTimerService: timerService,
        artifactStore,
        drawingJudge: failingJudge,
        matchResultService: {
          applyEvaluatedResult: errApply,
        } as unknown as MatchResultService,
      },
    );
    expect(failingJudge.evaluateSubmission).toHaveBeenCalledTimes(1);
    expect(errApply).not.toHaveBeenCalled();
    expect(db.getMatch('match_j_err')?.status).toBe('EVALUATING');
  });
});
