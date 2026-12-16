import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type MatchRecoveryResponse,
  type MatchResultPayload,
  type MatchStatus,
  type RoomUpdatedPayload,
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
import { MatchCountdownService } from '../dist/modules/match/matchCountdown.service.js';
import { MatchProgressionService } from '../dist/modules/match/matchProgression.service.js';
import { MatchRecoveryService } from '../dist/modules/match/matchRecovery.service.js';
import { MatchRevealService } from '../dist/modules/match/matchReveal.service.js';
import { MatchTimerService } from '../dist/modules/match/matchTimer.service.js';
import { InMemorySubmissionArtifactStore } from '../dist/modules/match/submissionArtifact.store.js';
import {
  DISCONNECT_GRACE_TTL_MS,
  RoomLifecycleManager,
} from '../dist/modules/rooms/roomLifecycle.manager.js';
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
  updatedAt: Date;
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
  evaluatedAt: Date | null;
}

function createInMemoryRecoveryDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches = new Map<string, StoredMatch>();
  const rounds = new Map<string, StoredRound>();
  const submissions: StoredSubmission[] = [];
  const evaluations = new Map<string, StoredEvaluation>();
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
      findMany: vi.fn(
        async ({
          where,
        }: {
          where?: {
            closedAt?: null;
            status?: { in: MatchStatus[] };
            OR?: Array<{
              status?: { in: MatchStatus[] };
              matches?: { some?: { status?: { in: MatchStatus[] } } };
            }>;
          };
        }) =>
          [...rooms.values()]
            .filter((r) => {
              if (where?.closedAt !== undefined && r.closedAt !== null) {
                return false;
              }
              if (where?.status?.in && !where.status.in.includes(r.status)) {
                return false;
              }
              if (where?.OR) {
                const roomMatches = [...matches.values()].filter(
                  (m) => m.roomId === r.id,
                );
                return where.OR.some((clause) => {
                  if (
                    clause.status?.in &&
                    clause.status.in.includes(r.status)
                  ) {
                    return true;
                  }
                  const matchIn = clause.matches?.some?.status?.in;
                  if (matchIn) {
                    return roomMatches.some((m) => matchIn.includes(m.status));
                  }
                  return false;
                });
              }
              return true;
            })
            .map((r) => ({
              ...r,
              memberships: memberships
                .filter((m) => m.roomId === r.id && m.leftAt === null)
                .map((m) => {
                  const g = guests.get(m.guestId)!;
                  return {
                    ...m,
                    guest: { id: g.id, username: g.username, avatar: g.avatar },
                  };
                }),
            })),
      ),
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
        async ({
          where,
        }: {
          where: {
            guestId?: string;
            leftAt?: null;
            room?: { closedAt?: null; status?: MatchStatus };
          };
        }) =>
          memberships
            .filter((m) => {
              if (where.guestId !== undefined && m.guestId !== where.guestId) {
                return false;
              }
              if (where.leftAt === null && m.leftAt !== null) {
                return false;
              }
              const room = rooms.get(m.roomId);
              if (!room) return false;
              if (where.room?.closedAt === null && room.closedAt !== null) {
                return false;
              }
              if (
                where.room?.status !== undefined &&
                room.status !== where.room.status
              ) {
                return false;
              }
              return true;
            })
            .map((m) => {
              const room = rooms.get(m.roomId)!;
              return { ...m, room: { ...room } };
            }),
      ),
    },
    match: {
      findFirst: vi.fn(
        async ({ where }: { where: { id?: string; roomId?: string } }) => {
          const matching = [...matches.values()]
            .filter(
              (m) =>
                (where.id === undefined || m.id === where.id) &&
                (where.roomId === undefined || m.roomId === where.roomId),
            )
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          return matching[0] ? { ...matching[0] } : null;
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
        const r = rounds.get(where.id);
        if (!r) return null;
        const match = matches.get(r.matchId)!;
        const roundSubs = submissions
          .filter((s) => s.roundId === r.id)
          .map((s) => ({
            ...s,
            evaluation: evaluations.get(s.id) ?? null,
          }));
        return { ...r, match: { ...match }, submissions: roundSubs };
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
          where: {
            id?: string;
            matchId?: string;
            roundNumber?: number;
            status?: RoundStatus;
          };
        }) => {
          for (const r of rounds.values()) {
            if (
              (where.id === undefined || r.id === where.id) &&
              (where.matchId === undefined || r.matchId === where.matchId) &&
              (where.roundNumber === undefined ||
                r.roundNumber === where.roundNumber) &&
              (where.status === undefined || r.status === where.status)
            ) {
              const roundSubs = submissions
                .filter((s) => s.roundId === r.id)
                .map((s) => ({
                  ...s,
                  evaluation: evaluations.get(s.id) ?? null,
                }));
              return { ...r, submissions: roundSubs };
            }
          }
          return null;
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
    getRoom: (roomId: string) => rooms.get(roomId),
    seedMatchState: (opts: {
      roomId: string;
      matchId: string;
      hostId: string;
      guestId: string;
      status: MatchStatus;
      roomStatus?: MatchStatus;
      currentRoundNumber: number;
      playerOneScore?: number;
      playerTwoScore?: number;
      startedAt?: Date;
      updatedAt?: Date;
      round?: {
        id: string;
        roundNumber: number;
        isSuddenDeath: boolean;
        targetWord: string;
        status: RoundStatus;
        startedAt: Date | null;
        endsAt: Date | null;
        endedAt: Date | null;
      };
      submissions?: StoredSubmission[];
      evaluations?: StoredEvaluation[];
    }) => {
      const now = opts.startedAt ?? new Date('2026-12-06T12:00:00.000Z');
      rooms.set(opts.roomId, {
        id: opts.roomId,
        code: 'REC234',
        hostId: opts.hostId,
        status: opts.roomStatus ?? opts.status,
        joinOpen: false,
        difficulty: 'medium',
        rounds: 3,
        roundDurationSeconds: 60,
        lastActivityAt: now,
        closedAt: null,
        createdAt: now,
        updatedAt: opts.updatedAt ?? now,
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
        status: opts.status,
        currentRoundNumber: opts.currentRoundNumber,
        playerOneGuestId: opts.hostId,
        playerTwoGuestId: opts.guestId,
        playerOneScore: opts.playerOneScore ?? 0,
        playerTwoScore: opts.playerTwoScore ?? 0,
        winnerGuestId: null,
        startedAt: now,
        completedAt: null,
        createdAt: now,
        updatedAt: opts.updatedAt ?? now,
      });
      if (opts.round) {
        rounds.set(opts.round.id, {
          ...opts.round,
          matchId: opts.matchId,
        });
      }
      for (const s of opts.submissions ?? []) {
        submissions.push({ ...s });
      }
      for (const e of opts.evaluations ?? []) {
        evaluations.set(e.submissionId, { ...e });
      }
    },
  };
}

describe('M4.9 MatchRecoveryService & Active Match Grace/Reconnect/Startup', () => {
  let db: ReturnType<typeof createInMemoryRecoveryDb>;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let lifecycleManager: RoomLifecycleManager;
  let countdownService: MatchCountdownService;
  let timerService: MatchTimerService;
  let revealService: MatchRevealService;
  let progressionService: MatchProgressionService;
  let recoveryService: MatchRecoveryService;
  const clients: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryRecoveryDb();
    lifecycleManager = new RoomLifecycleManager();
    countdownService = new MatchCountdownService();
    timerService = new MatchTimerService();
    revealService = new MatchRevealService();
    progressionService = new MatchProgressionService();
    recoveryService = new MatchRecoveryService();

    const ioRef: { current?: TypedSocketServer } = {};
    const app = createApp({
      prisma: db.prisma as never,
      lifecycleManager,
      matchRevealService: revealService,
      matchProgressionService: progressionService,
      matchRecoveryService: recoveryService,
      getSocketServer: () => ioRef.current,
    });
    httpServer = createServer(app);
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      lifecycleManager,
      matchCountdownService: countdownService,
      matchTimerService: timerService,
      matchRecoveryService: recoveryService,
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
    lifecycleManager.clearAll();
    countdownService.shutdown();
    timerService.shutdown();
    revealService.shutdown();
    progressionService.shutdown();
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

  it('starts 30s grace on active-match disconnect, preserves timer, and restores full state on reconnect within grace', async () => {
    const p1 = await createGuest('RecP1');
    const p2 = await createGuest('RecP2');
    const startedAt = new Date(Date.now() - 15_000);
    const endsAt = new Date(Date.now() + 45_000);

    db.seedMatchState({
      roomId: 'room_1',
      matchId: 'match_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      status: 'ROUND_ACTIVE',
      currentRoundNumber: 1,
      startedAt,
      round: {
        id: 'round_1',
        roundNumber: 1,
        isSuddenDeath: false,
        targetWord: 'telescope',
        status: 'ACTIVE',
        startedAt,
        endsAt,
        endedAt: null,
      },
      submissions: [
        {
          id: 'sub_1',
          roundId: 'round_1',
          guestId: p1.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date(),
        },
      ],
    });

    const p1Sock = await connectSocket(p1.rawToken);
    const p2Sock = await connectSocket(p2.rawToken);
    const p1RoomUpdates: RoomUpdatedPayload[] = [];
    p1Sock.on(SOCKET_EVENTS.ROOM_UPDATED, (p) => p1RoomUpdates.push(p));

    // P2 disconnects -> P1 sees P2 disconnected, grace timer starts, match remains ROUND_ACTIVE
    p2Sock.disconnect();
    await vi.waitFor(() => {
      const last = p1RoomUpdates.at(-1);
      expect(
        last?.room.players.find((pl) => pl.guestId === p2.guest.guestId)
          ?.connectionStatus,
      ).toBe('disconnected');
    });
    expect(db.getMatch('match_1')?.status).toBe('ROUND_ACTIVE');

    // P2 reconnects (e.g. browser refresh) -> sees connected and restores recovery snapshot
    const p2Reconnected = await connectSocket(p2.rawToken);
    expect(p2Reconnected.connected).toBe(true);
    await vi.waitFor(() => {
      const last = p1RoomUpdates.at(-1);
      expect(
        last?.room.players.find((pl) => pl.guestId === p2.guest.guestId)
          ?.connectionStatus,
      ).toBe('connected');
    });

    const recoveryRes = await fetch(`${baseUrl}/api/rooms/room_1/recovery`, {
      headers: {
        cookie: `${GUEST_SESSION_COOKIE_NAME}=${p1.rawToken}`,
      },
    });
    expect(recoveryRes.status).toBe(200);
    const recovery = (await recoveryRes.json()) as MatchRecoveryResponse;
    expect(recovery.match?.status).toBe('ROUND_ACTIVE');
    expect(recovery.activeRound).toMatchObject({
      roundId: 'round_1',
      targetWord: 'telescope',
      startedAt: startedAt.toISOString(),
      endsAt: endsAt.toISOString(),
      hasSubmitted: true,
    });
  });

  it('forfeits disconnected player after 30s grace expiry with remaining player as winner, and interrupts if both disconnect', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const p1 = await createGuest('ForfP1');
    const p2 = await createGuest('ForfP2');
    db.seedMatchState({
      roomId: 'room_1',
      matchId: 'match_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      status: 'COUNTDOWN',
      currentRoundNumber: 0,
      playerOneScore: 0,
      playerTwoScore: 0,
    });

    const emits: Array<{ event: string; payload: unknown }> = [];
    const originalTo = io.to.bind(io);
    vi.spyOn(io, 'to').mockImplementation((room) => {
      const b = originalTo(room);
      const origEmit = b.emit.bind(b);
      return {
        ...b,
        emit: (ev: string, p: unknown) => {
          if (room === roomChannel('room_1')) {
            emits.push({ event: ev, payload: p });
          }
          return origEmit(ev as never, p as never);
        },
      } as ReturnType<TypedSocketServer['to']>;
    });

    // Simulate P1 connected, P2 connected then P2 disconnects
    await lifecycleManager.handleSocketConnected(
      p1.guest.guestId,
      'sock_1',
      () => {},
      { prisma: db.prisma as never, io },
    );
    await lifecycleManager.handleSocketConnected(
      p2.guest.guestId,
      'sock_2',
      () => {},
      { prisma: db.prisma as never, io },
    );

    // Duplicate/stale old socket disconnect for P1 is ignored
    const stale = await lifecycleManager.handleSocketDisconnected(
      p1.guest.guestId,
      'sock_old',
      { prisma: db.prisma as never, io },
    );
    expect(stale.isLastSocket).toBe(false);

    // P2 disconnects
    await lifecycleManager.handleSocketDisconnected(
      p2.guest.guestId,
      'sock_2',
      {
        prisma: db.prisma as never,
        io,
        onMatchGraceExpired: async (roomId, guestId) => {
          await recoveryService.forfeitOnGraceExpiry(roomId, guestId, {
            prisma: db.prisma as never,
            io,
            lifecycleManager,
            matchCountdownService: countdownService,
            matchTimerService: timerService,
          });
        },
      },
    );

    // Advance 30 seconds -> P2 forfeits, P1 wins, MATCH_COMPLETED
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_TTL_MS);
    expect(db.getMatch('match_1')?.status).toBe('MATCH_COMPLETED');
    expect(db.getMatch('match_1')?.winnerGuestId).toBe(p1.guest.guestId);
    expect(db.getRoom('room_1')?.status).toBe('MATCH_COMPLETED');
    const matchResults = emits.filter(
      (e) => e.event === SOCKET_EVENTS.MATCH_RESULT,
    );
    expect(matchResults).toHaveLength(1);
    expect((matchResults[0]!.payload as MatchResultPayload).winnerGuestId).toBe(
      p1.guest.guestId,
    );

    // Duplicate forfeit is idempotent
    const dup = await recoveryService.forfeitOnGraceExpiry(
      'room_1',
      p2.guest.guestId,
      { prisma: db.prisma as never, io, lifecycleManager },
    );
    expect(dup).toBeNull();

    // Both players disconnected -> INTERRUPTED with no invented winner
    const p3 = await createGuest('BothP1');
    const p4 = await createGuest('BothP2');
    db.seedMatchState({
      roomId: 'room_both',
      matchId: 'match_both',
      hostId: p3.guest.guestId,
      guestId: p4.guest.guestId,
      status: 'ROUND_ACTIVE',
      currentRoundNumber: 1,
    });
    await lifecycleManager.handleSocketConnected(
      p3.guest.guestId,
      's3',
      () => {},
      { prisma: db.prisma as never, io },
    );
    await lifecycleManager.handleSocketConnected(
      p4.guest.guestId,
      's4',
      () => {},
      { prisma: db.prisma as never, io },
    );
    await lifecycleManager.handleSocketDisconnected(p3.guest.guestId, 's3', {
      prisma: db.prisma as never,
      io,
      onMatchGraceExpired: async (roomId, guestId) => {
        await recoveryService.forfeitOnGraceExpiry(roomId, guestId, {
          prisma: db.prisma as never,
          io,
          lifecycleManager,
        });
      },
    });
    await lifecycleManager.handleSocketDisconnected(p4.guest.guestId, 's4', {
      prisma: db.prisma as never,
      io,
    });
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_TTL_MS);
    expect(db.getMatch('match_both')?.status).toBe('INTERRUPTED');
    expect(db.getMatch('match_both')?.winnerGuestId).toBeNull();
  });

  it('recovers COUNTDOWN, ROUND_ACTIVE, EVALUATING, and ROUND_RESULT on startup idempotently and interrupts inconsistent matches', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const now = new Date('2026-12-06T12:00:10.000Z');
    vi.setSystemTime(now);

    const p1 = await createGuest('StartP1');
    const p2 = await createGuest('StartP2');

    // 1. COUNTDOWN started 3s ago -> 2s remaining
    db.seedMatchState({
      roomId: 'room_cd',
      matchId: 'match_cd',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      status: 'COUNTDOWN',
      currentRoundNumber: 0,
      startedAt: new Date(now.getTime() - 3_000),
      updatedAt: new Date(now.getTime() - 3_000),
    });

    // 2. ROUND_ACTIVE with 20s remaining
    db.seedMatchState({
      roomId: 'room_ra',
      matchId: 'match_ra',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      status: 'ROUND_ACTIVE',
      currentRoundNumber: 1,
      round: {
        id: 'round_ra',
        roundNumber: 1,
        isSuddenDeath: false,
        targetWord: 'house',
        status: 'ACTIVE',
        startedAt: new Date(now.getTime() - 40_000),
        endsAt: new Date(now.getTime() + 20_000),
        endedAt: null,
      },
    });

    // 3. ROUND_RESULT elapsed 4s ago -> 1s remaining
    db.seedMatchState({
      roomId: 'room_rr',
      matchId: 'match_rr',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      status: 'ROUND_RESULT',
      currentRoundNumber: 3,
      playerOneScore: 150,
      playerTwoScore: 120,
      round: {
        id: 'round_rr',
        roundNumber: 3,
        isSuddenDeath: false,
        targetWord: 'apple',
        status: 'ENDED',
        startedAt: new Date(now.getTime() - 70_000),
        endsAt: new Date(now.getTime() - 10_000),
        endedAt: new Date(now.getTime() - 4_000),
      },
      submissions: [
        {
          id: 'sub_rr_1',
          roundId: 'round_rr',
          guestId: p1.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date(now.getTime() - 10_000),
        },
        {
          id: 'sub_rr_2',
          roundId: 'round_rr',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: new Date(now.getTime() - 10_000),
        },
      ],
      evaluations: [
        {
          id: 'eval_rr_1',
          submissionId: 'sub_rr_1',
          status: 'SUCCEEDED',
          totalScore: 50,
          evaluatedAt: new Date(now.getTime() - 4_000),
        },
        {
          id: 'eval_rr_2',
          submissionId: 'sub_rr_2',
          status: 'SUCCEEDED',
          totalScore: 40,
          evaluatedAt: new Date(now.getTime() - 4_000),
        },
      ],
    });

    // 4. ROUND_ACTIVE missing its Round record -> INTERRUPTED
    db.seedMatchState({
      roomId: 'room_bad',
      matchId: 'match_bad',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      status: 'ROUND_ACTIVE',
      currentRoundNumber: 1,
    });

    const onCountdownCompleted = vi.fn();
    const res1 = await recoveryService.recoverActiveMatchesOnStartup({
      prisma: db.prisma as never,
      io,
      lifecycleManager,
      matchCountdownService: countdownService,
      matchTimerService: timerService,
      matchProgressionService: progressionService,
      onCountdownCompleted,
    });

    expect(res1.recoveredMatchIds).toEqual(
      expect.arrayContaining(['match_cd', 'match_ra', 'match_rr']),
    );
    expect(res1.interruptedMatchIds).toEqual(['match_bad']);
    expect(db.getMatch('match_bad')?.status).toBe('INTERRUPTED');
    expect(db.getMatch('match_bad')?.winnerGuestId).toBeNull();

    // Repeated startup recovery is idempotent
    const res2 = await recoveryService.recoverActiveMatchesOnStartup({
      prisma: db.prisma as never,
      io,
      lifecycleManager,
      matchCountdownService: countdownService,
      matchTimerService: timerService,
      matchProgressionService: progressionService,
    });
    expect(res2.recoveredMatchIds).toHaveLength(0);
    expect(res2.interruptedMatchIds).toHaveLength(0);

    // Advance 1s -> ROUND_RESULT (1s remaining) completes match
    await vi.advanceTimersByTimeAsync(1_000);
    expect(db.getMatch('match_rr')?.status).toBe('MATCH_COMPLETED');
    expect(db.getMatch('match_rr')?.winnerGuestId).toBe(p1.guest.guestId);

    // Advance another 1s (total 2s) -> COUNTDOWN (2s remaining) completes
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onCountdownCompleted).toHaveBeenCalledTimes(1);
    expect(timerService.hasActiveTimer('room_ra', 'round_ra')).toBe(true);
  });

  it('reconciles Room=ROUND_ACTIVE with Match=EVALUATING, resumes reveal when artifacts exist, and disables caching on /recovery', async () => {
    const now = new Date('2026-12-06T12:00:10.000Z');
    const p1 = await createGuest('MismatchP1');
    const p2 = await createGuest('MismatchP2');
    const artifactStore = new InMemorySubmissionArtifactStore();

    const { imagePath: p1Path } = await artifactStore.saveCanonicalDrawing({
      roomId: 'room_mismatch',
      matchId: 'match_mismatch',
      roundId: 'round_mismatch',
      guestId: p1.guest.guestId,
      operations: [
        {
          sequence: 1,
          type: 'stroke',
          tool: 'brush',
          color: '#111827',
          size: 4,
          opacity: 1,
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.5, y: 0.5 },
          ],
        },
      ],
      savedAt: now,
    });

    db.seedMatchState({
      roomId: 'room_mismatch',
      matchId: 'match_mismatch',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roomStatus: 'ROUND_ACTIVE',
      status: 'EVALUATING',
      currentRoundNumber: 1,
      round: {
        id: 'round_mismatch',
        roundNumber: 1,
        isSuddenDeath: false,
        targetWord: 'cat',
        status: 'ENDED',
        startedAt: new Date(now.getTime() - 60_000),
        endsAt: now,
        endedAt: now,
      },
      submissions: [
        {
          id: 'sub_mm_1',
          roundId: 'round_mismatch',
          guestId: p1.guest.guestId,
          imagePath: p1Path,
          isBlank: false,
          submittedAt: now,
        },
        {
          id: 'sub_mm_2',
          roundId: 'round_mismatch',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: now,
        },
      ],
    });

    const app = createApp({
      prisma: db.prisma as never,
      lifecycleManager,
      matchRevealService: revealService,
      matchRecoveryService: recoveryService,
      submissionArtifactStore: artifactStore,
    });
    const customServer = createServer(app);
    await new Promise<void>((resolve) => customServer.listen(0, resolve));
    try {
      const port = (customServer.address() as AddressInfo).port;

      const response = await fetch(
        `http://127.0.0.1:${port}/api/rooms/room_mismatch/recovery`,
        {
          headers: {
            cookie: `${GUEST_SESSION_COOKIE_NAME}=${p1.rawToken}`,
          },
        },
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('etag')).toBeNull();

      const body = (await response.json()) as MatchRecoveryResponse;
      expect(body.room.status).toBe('EVALUATING');
      expect(body.match?.status).toBe('EVALUATING');
      expect(body.activeRound).toBeNull();
      expect(body.reveal).not.toBeNull();
      expect(body.reveal?.roundId).toBe('round_mismatch');
      expect(db.getRoom('room_mismatch')?.status).toBe('EVALUATING');
    } finally {
      await new Promise<void>((resolve) => customServer.close(() => resolve()));
    }
  });

  it('transitions EVALUATING match with missing non-blank artifacts to INTERRUPTED on startup and recovery', async () => {
    const now = new Date('2026-12-06T12:00:10.000Z');
    const p1 = await createGuest('LostArtP1');
    const p2 = await createGuest('LostArtP2');
    const emptyArtifactStore = new InMemorySubmissionArtifactStore();

    db.seedMatchState({
      roomId: 'room_lost_art',
      matchId: 'match_lost_art',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
      roomStatus: 'ROUND_ACTIVE',
      status: 'EVALUATING',
      currentRoundNumber: 1,
      round: {
        id: 'round_lost_art',
        roundNumber: 1,
        isSuddenDeath: false,
        targetWord: 'dog',
        status: 'ENDED',
        startedAt: new Date(now.getTime() - 60_000),
        endsAt: now,
        endedAt: now,
      },
      submissions: [
        {
          id: 'sub_la_1',
          roundId: 'round_lost_art',
          guestId: p1.guest.guestId,
          imagePath: 'submissions/room_lost_art/round_lost_art/p1.json',
          isBlank: false,
          submittedAt: now,
        },
        {
          id: 'sub_la_2',
          roundId: 'round_lost_art',
          guestId: p2.guest.guestId,
          imagePath: null,
          isBlank: true,
          submittedAt: now,
        },
      ],
    });

    const startup = await recoveryService.recoverActiveMatchesOnStartup({
      prisma: db.prisma as never,
      io,
      lifecycleManager,
      matchCountdownService: countdownService,
      matchTimerService: timerService,
      matchRevealService: revealService,
      matchProgressionService: progressionService,
      artifactStore: emptyArtifactStore,
    });

    expect(startup.interruptedMatchIds).toEqual(['match_lost_art']);
    expect(db.getRoom('room_lost_art')?.status).toBe('INTERRUPTED');
    expect(db.getMatch('match_lost_art')?.status).toBe('INTERRUPTED');

    const recovered = await recoveryService.getRecoveryState(
      p1.guest,
      'room_lost_art',
      {
        prisma: db.prisma as never,
        lifecycleManager,
        matchRevealService: revealService,
        artifactStore: emptyArtifactStore,
      },
    );
    expect(recovered.room.status).toBe('INTERRUPTED');
    expect(recovered.match?.status).toBe('INTERRUPTED');
    expect(recovered.matchResult?.status).toBe('INTERRUPTED');
  });
});
