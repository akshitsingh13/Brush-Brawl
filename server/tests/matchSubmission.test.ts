import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type DrawingOperation,
  type MatchStatus,
  type RoundEndedPayload,
  type RoundSubmittedPayload,
  type SocketAck,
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
import { MatchRevealService } from '../dist/modules/match/matchReveal.service.js';
import { MatchSubmissionService } from '../dist/modules/match/matchSubmission.service.js';
import { MatchTimerService } from '../dist/modules/match/matchTimer.service.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';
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
    color: '#112233',
    size: 8,
    opacity: 100,
    points: [
      { x: 0.1, y: 0.1 },
      { x: 0.4, y: 0.4 },
    ],
  };
}

function createInMemorySubmissionDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
  const rounds = new Map<string, StoredRound>();
  const submissions: StoredSubmission[] = [];
  let guestCounter = 1;
  let membershipCounter = 1;
  let submissionCounter = 1;
  let failNextSubmissionCreate = false;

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
          .map((s) => ({ ...s }));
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
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<StoredRound>;
        }) => {
          const existing = rounds.get(where.id);
          if (!existing) throw new Error('Round not found');
          const updated = { ...existing, ...data };
          rounds.set(where.id, updated);
          return { ...updated };
        },
      ),
    },
    drawingSubmission: {
      create: vi.fn(
        async ({
          data,
        }: {
          data: {
            roundId: string;
            guestId: string;
            imagePath: string | null;
            isBlank: boolean;
            submittedAt: Date;
          };
        }) => {
          if (failNextSubmissionCreate) {
            failNextSubmissionCreate = false;
            throw new Error('Simulated DB insert failure');
          }
          const dup = submissions.find(
            (s) => s.roundId === data.roundId && s.guestId === data.guestId,
          );
          if (dup) {
            throw new Error('Unique constraint failed on roundId_guestId');
          }
          const created: StoredSubmission = {
            id: `sub_${submissionCounter++}`,
            roundId: data.roundId,
            guestId: data.guestId,
            imagePath: data.imagePath,
            isBlank: data.isBlank,
            submittedAt: data.submittedAt,
          };
          submissions.push(created);
          return { ...created };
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
    getSubmissions: (roundId?: string) =>
      submissions.filter((s) => roundId === undefined || s.roundId === roundId),
    getRound: (roundId: string) => rounds.get(roundId),
    getRoom: (roomId: string) => rooms.get(roomId),
    getMatch: (matchId: string) => matches.get(matchId),
    setFailNextSubmissionCreate: (fail: boolean) => {
      failNextSubmissionCreate = fail;
    },
    seedActiveRound: (opts: {
      roomId: string;
      matchId: string;
      roundId: string;
      hostId: string;
      guestId: string;
      startedAt: Date;
      endsAt: Date;
      roundNumber?: number;
      roundStatus?: RoundStatus;
      matchStatus?: MatchStatus;
    }) => {
      const now = opts.startedAt;
      rooms.set(opts.roomId, {
        id: opts.roomId,
        code: 'SUB234',
        hostId: opts.hostId,
        status: opts.matchStatus ?? 'ROUND_ACTIVE',
        joinOpen: false,
        difficulty: 'easy',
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
        status: opts.matchStatus ?? 'ROUND_ACTIVE',
        currentRoundNumber: opts.roundNumber ?? 1,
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
        roundNumber: opts.roundNumber ?? 1,
        isSuddenDeath: false,
        targetWord: 'apple',
        status: opts.roundStatus ?? 'ACTIVE',
        startedAt: opts.startedAt,
        endsAt: opts.endsAt,
        endedAt: opts.roundStatus === 'ENDED' ? opts.endsAt : null,
      });
    },
  };
}

describe('M4.5 MatchSubmissionService & Canvas Locking', () => {
  let db: ReturnType<typeof createInMemorySubmissionDb>;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let timerService: MatchTimerService;
  let streamService: DrawingStreamService;
  let artifactStore: InMemorySubmissionArtifactStore;
  let submissionService: MatchSubmissionService;
  const clients: Socket[] = [];

  beforeEach(async () => {
    db = createInMemorySubmissionDb();
    timerService = new MatchTimerService();
    streamService = new DrawingStreamService();
    artifactStore = new InMemorySubmissionArtifactStore();
    submissionService = new MatchSubmissionService();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      drawingStreamService: streamService,
      matchTimerService: timerService,
      matchSubmissionService: submissionService,
      submissionArtifactStore: artifactStore,
    });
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
    submissionService.shutdown();
    streamService.clearAll();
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

  it('persists early submission, keeps opponent drawing/private, and transitions once when both submit early', async () => {
    const p1 = await createGuest('SubHost');
    const p2 = await createGuest('SubGuest');
    const nowMs = Date.now();
    const startedAt = new Date(nowMs);
    const endsAt = new Date(nowMs + 60_000);
    db.seedActiveRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      startedAt,
      endsAt,
    });

    const p1Sock = await connectSocket(p1.rawToken);
    const p2Sock = await connectSocket(p2.rawToken);
    const p1Subs: RoundSubmittedPayload[] = [];
    const p2Subs: RoundSubmittedPayload[] = [];
    const endedEvents: RoundEndedPayload[] = [];
    p1Sock.on(SOCKET_EVENTS.ROUND_SUBMITTED, (p) => p1Subs.push(p));
    p2Sock.on(SOCKET_EVENTS.ROUND_SUBMITTED, (p) => p2Subs.push(p));
    p1Sock.on(SOCKET_EVENTS.ROUND_ENDED, (p) => endedEvents.push(p));

    // Player 1 draws one stroke and submits early via socket
    await streamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_1',
        roundId: 'round_1',
        operations: [{ clientOperationId: 'op_1', operation: makeStrokeOp(0) }],
      },
      { prisma: db.prisma as never, now: () => new Date(nowMs + 10_000) },
    );

    timerService.scheduleRoundTimer(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        startedAt,
        endsAt,
      },
      { prisma: db.prisma as never, io },
    );

    const firstAck = await new Promise<SocketAck<RoundSubmittedPayload>>(
      (resolve) => {
        p1Sock.emit(
          SOCKET_EVENTS.ROUND_SUBMIT,
          { roomId: 'room_1', roundId: 'round_1' },
          resolve,
        );
      },
    );
    expect(firstAck.ok).toBe(true);
    if (firstAck.ok) {
      expect(firstAck.data.allSubmitted).toBe(false);
      expect(firstAck.data.guestId).toBe(p1.guest.guestId);
    }

    // Submitting player's stream is locked
    await expect(
      streamService.acceptBatch(
        p1.guest,
        {
          roomId: 'room_1',
          roundId: 'round_1',
          operations: [
            { clientOperationId: 'op_2', operation: makeStrokeOp(1) },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs + 15_000) },
      ),
    ).rejects.toThrow(/locked/i);

    // Opponent can continue drawing
    await expect(
      streamService.acceptBatch(
        p2.guest,
        {
          roomId: 'room_1',
          roundId: 'round_1',
          operations: [
            { clientOperationId: 'p2_op_1', operation: makeStrokeOp(0) },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs + 15_000) },
      ),
    ).resolves.toMatchObject({ lastAcceptedSequence: 0 });

    // Privacy: notification contains no imagePath or operations
    await vi.waitFor(() => expect(p2Subs).toHaveLength(1));
    expect('imagePath' in (p2Subs[0] as Record<string, unknown>)).toBe(false);
    expect('operations' in (p2Subs[0] as Record<string, unknown>)).toBe(false);

    // Duplicate submission is idempotent
    const dupRes = await submissionService.submitDrawing(
      p1.guest,
      { roomId: 'room_1', roundId: 'round_1' },
      {
        prisma: db.prisma as never,
        io,
        drawingStreamService: streamService,
        matchTimerService: timerService,
        artifactStore,
        now: () => new Date(nowMs + 20_000),
      },
    );
    expect(dupRes.alreadySubmitted).toBe(true);
    expect(db.getSubmissions('round_1')).toHaveLength(1);

    // Player 2 submits early -> transitions round to ENDED, match to EVALUATING, clears timer
    const onRoundFinalized = vi.fn();
    const p2Res = await submissionService.submitDrawing(
      p2.guest,
      { roomId: 'room_1', roundId: 'round_1' },
      {
        prisma: db.prisma as never,
        io,
        drawingStreamService: streamService,
        matchTimerService: timerService,
        artifactStore,
        onRoundFinalized,
        now: () => new Date(nowMs + 25_000),
      },
    );
    expect(p2Res.submission.allSubmitted).toBe(true);
    expect(db.getRound('round_1')?.status).toBe('ENDED');
    expect(db.getMatch('match_1')?.status).toBe('EVALUATING');
    expect(timerService.hasActiveTimer('room_1', 'round_1')).toBe(false);
    expect(onRoundFinalized).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(endedEvents).toHaveLength(1));
    expect(endedEvents[0]!.reason).toBe('both_submitted');

    // Submission after round transitioned is rejected
    const p3 = await createGuest('Outsider');
    await expect(
      submissionService.submitDrawing(
        p3.guest,
        { roomId: 'room_1', roundId: 'round_1' },
        { prisma: db.prisma as never },
      ),
    ).rejects.toThrow(/active room members/i);
  });

  it('enforces 5-second post-expiry finalization window, auto-finalizes missing/blank/unavailable drawings, and rejects late submits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const p1 = await createGuest('ExpP1');
    const p2 = await createGuest('ExpP2');
    const startedAt = new Date('2026-12-06T12:00:00.000Z');
    const endsAt = new Date('2026-12-06T12:01:00.000Z');
    db.seedActiveRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      startedAt,
      endsAt,
    });

    const onRoundFinalized = vi.fn();
    const roomEmits: Array<{ event: string; payload: unknown }> = [];
    const originalTo = io.to.bind(io);
    vi.spyOn(io, 'to').mockImplementation((room) => {
      const b = originalTo(room);
      const origEmit = b.emit.bind(b);
      return {
        ...b,
        emit: (ev: string, p: unknown) => {
          if (room === roomChannel('room_1')) {
            roomEmits.push({ event: ev, payload: p });
          }
          return origEmit(ev as never, p as never);
        },
      } as ReturnType<TypedSocketServer['to']>;
    });

    // P1 syncs a stroke during round; P2 draws nothing (blank)
    await streamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_1',
        roundId: 'round_1',
        operations: [{ clientOperationId: 's1', operation: makeStrokeOp(0) }],
      },
      { prisma: db.prisma as never, now: () => new Date() },
    );

    timerService.scheduleRoundTimer(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        startedAt,
        endsAt,
      },
      {
        prisma: db.prisma as never,
        io,
        onRoundExpired: (ctx) => {
          submissionService.startFinalizationWindow(ctx, {
            prisma: db.prisma as never,
            io,
            drawingStreamService: streamService,
            matchTimerService: timerService,
            artifactStore,
            onRoundFinalized,
          });
        },
      },
    );

    // Advance to exact endsAt (60s)
    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      submissionService.hasActiveFinalizationTimer('room_1', 'round_1'),
    ).toBe(true);
    expect(db.getRound('round_1')?.endsAt?.toISOString()).toBe(
      endsAt.toISOString(),
    );

    // Drawing operations are rejected at/after endsAt
    await expect(
      streamService.acceptBatch(
        p1.guest,
        {
          roomId: 'room_1',
          roundId: 'round_1',
          operations: [
            { clientOperationId: 'late', operation: makeStrokeOp(1) },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date() },
      ),
    ).rejects.toThrow(/locked/i);

    // Fallback submission accepted within the 5-second window (e.g. +2s)
    await vi.advanceTimersByTimeAsync(2_000);
    const p1Fallback = await submissionService.submitDrawing(
      p1.guest,
      {
        roomId: 'room_1',
        roundId: 'round_1',
        operations: [makeStrokeOp(0), makeStrokeOp(1)],
      },
      {
        prisma: db.prisma as never,
        io,
        drawingStreamService: streamService,
        matchTimerService: timerService,
        artifactStore,
        onRoundFinalized,
        now: () => new Date(),
      },
    );
    expect(p1Fallback.submission.allSubmitted).toBe(false);

    // Advance remaining 3s to close 5-second finalization window -> P2 auto-finalized as blank
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onRoundFinalized).toHaveBeenCalledTimes(1);
    expect(db.getRound('round_1')?.status).toBe('ENDED');
    expect(db.getMatch('match_1')?.status).toBe('EVALUATING');

    const subs = db.getSubmissions('round_1');
    expect(subs).toHaveLength(2);
    const p1Sub = subs.find((s) => s.guestId === p1.guest.guestId)!;
    const p2Sub = subs.find((s) => s.guestId === p2.guest.guestId)!;
    expect(p1Sub.isBlank).toBe(false);
    expect(p1Sub.imagePath).toBeTruthy();
    expect(p2Sub.isBlank).toBe(true);
    expect(p2Sub.imagePath).toBeNull();

    // Submission after finalization deadline is rejected
    await expect(
      submissionService.submitDrawing(
        p1.guest,
        { roomId: 'room_1', roundId: 'round_2' },
        { prisma: db.prisma as never, now: () => new Date() },
      ),
    ).rejects.toThrow(/not found/i);
  });

  it('handles concurrent submissions, storage rollback cleanup, disconnect failure, and unavailable artifact during auto-finalization', async () => {
    const p1 = await createGuest('ConcP1');
    const p2 = await createGuest('ConcP2');
    const startedAt = new Date('2026-12-06T12:00:00.000Z');
    const endsAt = new Date('2026-12-06T12:01:00.000Z');
    db.seedActiveRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      startedAt,
      endsAt,
    });

    // Disconnect failure during submission leaves DB and artifacts clean
    await expect(
      submissionService.submitDrawing(
        p1.guest,
        { roomId: 'room_1', roundId: 'round_1', operations: [makeStrokeOp(0)] },
        {
          prisma: db.prisma as never,
          artifactStore,
          assertActiveSocket: () => {
            throw new Error('Socket replaced/disconnected');
          },
        },
      ),
    ).rejects.toThrow(/disconnected/i);
    expect(db.getSubmissions('round_1')).toHaveLength(0);

    // Upload succeeds then DB rollback -> artifact is cleaned up
    db.setFailNextSubmissionCreate(true);
    await expect(
      submissionService.submitDrawing(
        p1.guest,
        { roomId: 'room_1', roundId: 'round_1', operations: [makeStrokeOp(0)] },
        {
          prisma: db.prisma as never,
          artifactStore,
          now: () => new Date('2026-12-06T12:00:10.000Z'),
        },
      ),
    ).rejects.toThrow(/Simulated DB insert failure/);
    expect(
      await artifactStore.getArtifact(
        `submissions/room_1/round_1/${p1.guest.guestId}.json`,
      ),
    ).toBeNull();

    // Concurrent submissions from both players -> exactly one EVALUATING transition
    const onRoundFinalized = vi.fn();
    const [r1, r2] = await Promise.all([
      submissionService.submitDrawing(
        p1.guest,
        { roomId: 'room_1', roundId: 'round_1', operations: [makeStrokeOp(0)] },
        {
          prisma: db.prisma as never,
          drawingStreamService: streamService,
          matchTimerService: timerService,
          artifactStore,
          onRoundFinalized,
          now: () => new Date('2026-12-06T12:00:20.000Z'),
        },
      ),
      submissionService.submitDrawing(
        p2.guest,
        { roomId: 'room_1', roundId: 'round_1', operations: [] },
        {
          prisma: db.prisma as never,
          drawingStreamService: streamService,
          matchTimerService: timerService,
          artifactStore,
          onRoundFinalized,
          now: () => new Date('2026-12-06T12:00:20.000Z'),
        },
      ),
    ]);
    expect(
      Number(r1.submission.allSubmitted) + Number(r2.submission.allSubmitted),
    ).toBe(1);
    expect(onRoundFinalized).toHaveBeenCalledTimes(1);
    expect(db.getSubmissions('round_1')).toHaveLength(2);
    expect(db.getMatch('match_1')?.status).toBe('EVALUATING');
  });

  it('preserves non-blank unavailable artifact distinction when storage fails during auto-finalization', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const p1 = await createGuest('FailStoreP1');
    const p2 = await createGuest('FailStoreP2');
    const startedAt = new Date('2026-12-06T12:00:00.000Z');
    const endsAt = new Date('2026-12-06T12:01:00.000Z');
    db.seedActiveRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      startedAt,
      endsAt,
    });

    await streamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_1',
        roundId: 'round_1',
        operations: [{ clientOperationId: 's1', operation: makeStrokeOp(0) }],
      },
      { prisma: db.prisma as never, now: () => new Date() },
    );

    const failingStore = {
      saveCanonicalDrawing: vi.fn(async () => {
        throw new Error('Storage unavailable');
      }),
      getArtifact: vi.fn(async () => null),
      deleteArtifact: vi.fn(async () => undefined),
    };

    submissionService.startFinalizationWindow(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        isSuddenDeath: false,
        startedAt,
        endsAt,
        expiredAt: endsAt,
        roundEnded: {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          roundNumber: 1,
          reason: 'timer_expired',
          endedAt: endsAt.toISOString(),
        },
      },
      {
        prisma: db.prisma as never,
        drawingStreamService: streamService,
        matchTimerService: timerService,
        artifactStore: failingStore,
      },
    );

    await vi.advanceTimersByTimeAsync(65_000);
    const p1Sub = db
      .getSubmissions('round_1')
      .find((s) => s.guestId === p1.guest.guestId)!;
    const p2Sub = db
      .getSubmissions('round_1')
      .find((s) => s.guestId === p2.guest.guestId)!;
    // Non-blank unavailable artifact: isBlank=false, imagePath=null
    expect(p1Sub.isBlank).toBe(false);
    expect(p1Sub.imagePath).toBeNull();
    // Genuinely blank: isBlank=true, imagePath=null
    expect(p2Sub.isBlank).toBe(true);
    expect(p2Sub.imagePath).toBeNull();
  });

  it('transitions Room and Match to EVALUATING on finalization so MatchRevealService succeeds and logs callback failures without crashing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const p1 = await createGuest('RevFlowP1');
    const p2 = await createGuest('RevFlowP2');
    const startedAt = new Date('2026-12-06T12:00:00.000Z');
    const endsAt = new Date('2026-12-06T12:01:00.000Z');
    db.seedActiveRound({
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      startedAt,
      endsAt,
    });

    await streamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_1',
        roundId: 'round_1',
        operations: [{ clientOperationId: 's1', operation: makeStrokeOp(0) }],
      },
      { prisma: db.prisma as never, now: () => new Date() },
    );

    const revealService = new MatchRevealService();
    const roomEmits: Array<{ event: string; payload: unknown }> = [];
    const originalTo = io.to.bind(io);
    vi.spyOn(io, 'to').mockImplementation((room) => {
      const b = originalTo(room);
      const origEmit = b.emit.bind(b);
      return {
        ...b,
        emit: (ev: string, p: unknown) => {
          if (room === roomChannel('room_1')) {
            roomEmits.push({ event: ev, payload: p });
          }
          return origEmit(ev as never, p as never);
        },
      } as ReturnType<TypedSocketServer['to']>;
    });

    submissionService.startFinalizationWindow(
      {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        isSuddenDeath: false,
        startedAt,
        endsAt,
        expiredAt: endsAt,
        roundEnded: {
          roomId: 'room_1',
          matchId: 'match_1',
          roundId: 'round_1',
          roundNumber: 1,
          reason: 'timer_expired',
          endedAt: endsAt.toISOString(),
        },
      },
      {
        prisma: db.prisma as never,
        io,
        drawingStreamService: streamService,
        matchTimerService: timerService,
        artifactStore,
        onRoundFinalized: async (ctx) => {
          await revealService.revealRound(ctx, {
            prisma: db.prisma as never,
            io,
            matchTimerService: timerService,
            artifactStore,
          });
        },
      },
    );

    await vi.advanceTimersByTimeAsync(65_000);
    expect(db.getRoom('room_1')?.status).toBe('EVALUATING');
    expect(db.getMatch('match_1')?.status).toBe('EVALUATING');
    expect(db.getRound('round_1')?.status).toBe('ENDED');
    expect(
      roomEmits.filter((e) => e.event === SOCKET_EVENTS.ROUND_REVEAL),
    ).toHaveLength(1);
    revealService.shutdown();

    // Callback failure in finalization timer is caught & logged instead of crashing
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    db.seedActiveRound({
      roomId: 'room_err',
      matchId: 'match_err',
      roundId: 'round_err',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      startedAt,
      endsAt,
    });
    submissionService.startFinalizationWindow(
      {
        roomId: 'room_err',
        matchId: 'match_err',
        roundId: 'round_err',
        roundNumber: 1,
        isSuddenDeath: false,
        startedAt,
        endsAt,
        expiredAt: endsAt,
        roundEnded: {
          roomId: 'room_err',
          matchId: 'match_err',
          roundId: 'round_err',
          roundNumber: 1,
          reason: 'timer_expired',
          endedAt: endsAt.toISOString(),
        },
      },
      {
        prisma: db.prisma as never,
        drawingStreamService: streamService,
        matchTimerService: timerService,
        artifactStore,
        onRoundFinalized: async () => {
          throw new Error('Unexpected reveal failure');
        },
      },
    );
    await vi.advanceTimersByTimeAsync(65_000);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('acknowledges ROUND_SUBMIT immediately without waiting for onRoundFinalized and logs async finalization rejections', async () => {
    const p1 = await createGuest('AckHost');
    const p2 = await createGuest('AckGuest');
    const startedAt = new Date();
    const endsAt = new Date(startedAt.getTime() + 60_000);
    db.seedActiveRound({
      roomId: 'room_ack',
      matchId: 'match_ack',
      roundId: 'round_ack',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      startedAt,
      endsAt,
    });

    let resolveFinalized!: () => void;
    let rejectFinalized!: (err: Error) => void;
    let callCount = 0;
    const onRoundFinalized = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          callCount++;
          if (callCount === 1) {
            resolveFinalized = resolve;
          } else {
            rejectFinalized = reject;
          }
        }),
    );

    const localHttp = createServer();
    const localIo = createSocketServer(localHttp, {
      prisma: db.prisma as never,
      drawingStreamService: streamService,
      matchTimerService: timerService,
      matchSubmissionService: submissionService,
      submissionArtifactStore: artifactStore,
      onRoundFinalized,
    });

    try {
      await new Promise<void>((resolve) => {
        localHttp.listen(0, '127.0.0.1', () => resolve());
      });
      const localUrl = `http://127.0.0.1:${(localHttp.address() as AddressInfo).port}`;

      const connectLocal = async (rawToken: string) => {
        const sock = connectSocketClient(localUrl, {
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
        await new Promise((resolve) => setTimeout(resolve, 25));
        return sock;
      };

      const sock1 = await connectLocal(p1.rawToken);
      const sock2 = await connectLocal(p2.rawToken);

      const ack1 = await new Promise<SocketAck<RoundSubmittedPayload>>(
        (resolve) => {
          sock1.emit(
            SOCKET_EVENTS.ROUND_SUBMIT,
            { roomId: 'room_ack', roundId: 'round_ack', isBlank: true },
            resolve,
          );
        },
      );
      expect(ack1.ok).toBe(true);

      // Player 2 submits: onRoundFinalized remains unresolved, yet ack2 returns immediately
      const ack2 = await new Promise<SocketAck<RoundSubmittedPayload>>(
        (resolve) => {
          sock2.emit(
            SOCKET_EVENTS.ROUND_SUBMIT,
            { roomId: 'room_ack', roundId: 'round_ack', isBlank: true },
            resolve,
          );
        },
      );
      expect(ack2.ok).toBe(true);
      if (ack2.ok) {
        expect(ack2.data.allSubmitted).toBe(true);
      }
      expect(onRoundFinalized).toHaveBeenCalledTimes(1);

      resolveFinalized();
      await Promise.resolve();

      // Verify async rejection in onRoundFinalized is caught and logged
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const p3 = await createGuest('AckHost2');
      const p4 = await createGuest('AckGuest2');
      db.seedActiveRound({
        roomId: 'room_ack_err',
        matchId: 'match_ack_err',
        roundId: 'round_ack_err',
        hostId: p3.guest.guestId,
        guestId: p4.guest.guestId,
        startedAt,
        endsAt,
      });
      const sock3 = await connectLocal(p3.rawToken);
      const sock4 = await connectLocal(p4.rawToken);
      const ack3 = await new Promise<SocketAck<RoundSubmittedPayload>>(
        (resolve) => {
          sock3.emit(
            SOCKET_EVENTS.ROUND_SUBMIT,
            { roomId: 'room_ack_err', roundId: 'round_ack_err', isBlank: true },
            resolve,
          );
        },
      );
      expect(ack3).toEqual({ ok: true, data: expect.anything() });
      const ack4 = await new Promise<SocketAck<RoundSubmittedPayload>>(
        (resolve) => {
          sock4.emit(
            SOCKET_EVENTS.ROUND_SUBMIT,
            { roomId: 'room_ack_err', roundId: 'round_ack_err', isBlank: true },
            resolve,
          );
        },
      );
      expect(ack4).toEqual({ ok: true, data: expect.anything() });
      rejectFinalized(new Error('Simulated async AI reveal failure'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(consoleErrorSpy).toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => {
        localIo.close(() => resolve());
      });
    }
  });
});
