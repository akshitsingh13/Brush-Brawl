import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  RESULTS_RETURN_TIMEOUT_MS,
  SOCKET_EVENTS,
  type MatchStatus,
  type ResultsReturnUpdatedPayload,
  type RoomUpdatedPayload,
  type SocketAck,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import { MatchCountdownService } from '../dist/modules/match/matchCountdown.service.js';
import { MatchRecoveryService } from '../dist/modules/match/matchRecovery.service.js';
import { MatchRematchService } from '../dist/modules/match/matchRematch.service.js';
import { MatchReturnService } from '../dist/modules/match/matchReturn.service.js';
import { cleanupExpiredReports } from '../dist/modules/reports/reports.service.js';
import { RoomLifecycleManager } from '../dist/modules/rooms/roomLifecycle.manager.js';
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
  winnerGuestId: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  rematchRequestedByGuestId: string | null;
  rematchAcceptedGuestIds: string[];
  rematchExpiresAt: Date | null;
  returnRequestedByGuestIds: string[];
  returnDeadlineAt: Date | null;
  createdAt: Date;
}

interface StoredReport {
  id: string;
  roomId: string | null;
  expiresAt: Date;
}

function createInMemoryM64Db() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches: StoredMatch[] = [];
  const reports: StoredReport[] = [];
  let guestCounter = 1;
  let membershipCounter = 1;

  const attachGuests = (list: StoredMembership[]) =>
    list.map((m) => ({
      ...m,
      guest: guests.get(m.guestId)!,
    }));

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
          const g: StoredGuest = {
            id: `guest_${guestCounter++}`,
            username: data.username,
            avatar: data.avatar,
            sessionTokenHash: data.sessionTokenHash,
            createdAt: new Date(),
            lastSeenAt: new Date(),
          };
          guests.set(g.id, g);
          return { ...g };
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
          const g = guests.get(where.id)!;
          g.lastSeenAt = data.lastSeenAt;
          return { ...g };
        },
      ),
    },
    room: {
      findUnique: vi.fn(
        async ({
          where,
          include,
        }: {
          where: { id: string };
          include?: unknown;
        }) => {
          const r = rooms.get(where.id);
          if (!r) return null;
          if (!include) return { ...r };
          const active = memberships.filter(
            (m) => m.roomId === r.id && m.leftAt === null,
          );
          return { ...r, memberships: attachGuests(active) };
        },
      ),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where?: {
            closedAt?: null | { not?: null; lte?: Date };
            status?: MatchStatus | { in?: MatchStatus[] };
            lastActivityAt?: { lte?: Date };
          };
        } = {}) => {
          const list = Array.from(rooms.values()).filter((r) => {
            if (where?.closedAt === null && r.closedAt !== null) return false;
            if (
              where?.closedAt &&
              typeof where.closedAt === 'object' &&
              where.closedAt.not === null
            ) {
              if (r.closedAt === null) return false;
              if (
                where.closedAt.lte &&
                r.closedAt.getTime() > where.closedAt.lte.getTime()
              ) {
                return false;
              }
            }
            if (where?.status) {
              if (typeof where.status === 'string' && r.status !== where.status)
                return false;
              if (
                typeof where.status === 'object' &&
                where.status.in &&
                !where.status.in.includes(r.status)
              ) {
                return false;
              }
            }
            if (
              where?.lastActivityAt?.lte &&
              r.lastActivityAt.getTime() > where.lastActivityAt.lte.getTime()
            ) {
              return false;
            }
            return true;
          });
          return list.map((r) => {
            const active = memberships.filter(
              (m) => m.roomId === r.id && m.leftAt === null,
            );
            return { ...r, memberships: attachGuests(active) };
          });
        },
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<StoredRoom>;
        }) => {
          const r = rooms.get(where.id)!;
          Object.assign(r, data, { updatedAt: new Date() });
          const active = memberships.filter(
            (m) => m.roomId === r.id && m.leftAt === null,
          );
          return { ...r, memberships: attachGuests(active) };
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
        if (!rooms.has(where.id)) return { count: 0 };
        rooms.delete(where.id);
        for (const rep of reports) {
          if (rep.roomId === where.id) {
            // Simulates ON DELETE SET NULL
            rep.roomId = null;
          }
        }
        return { count: 1 };
      }),
    },
    roomMembership: {
      findMany: vi.fn(
        async ({ where }: { where: { guestId?: string; leftAt: null } }) => {
          const list = memberships.filter(
            (m) =>
              m.leftAt === null &&
              (!where.guestId || m.guestId === where.guestId),
          );
          return list.map((m) => ({
            ...m,
            room: rooms.get(m.roomId)!,
          }));
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { roomId: string; leftAt: null };
          data: { isReady: boolean };
        }) => {
          let count = 0;
          for (const m of memberships) {
            if (m.roomId === where.roomId && m.leftAt === null) {
              m.isReady = data.isReady;
              count++;
            }
          }
          return { count };
        },
      ),
    },
    match: {
      findFirst: vi.fn(async ({ where }: { where: { roomId: string } }) => {
        const matching = matches
          .filter((m) => m.roomId === where.roomId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return matching[0] ? { ...matching[0] } : null;
      }),
      findMany: vi.fn(async () => []),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<StoredMatch>;
        }) => {
          const target = matches.find((m) => m.id === where.id);
          if (!target) return null;
          Object.assign(target, data);
          return { ...target };
        },
      ),
    },
    round: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    report: {
      deleteMany: vi.fn(
        async ({ where }: { where: { expiresAt: { lte: Date } } }) => {
          let count = 0;
          for (let i = reports.length - 1; i >= 0; i--) {
            if (
              reports[i]!.expiresAt.getTime() <= where.expiresAt.lte.getTime()
            ) {
              reports.splice(i, 1);
              count++;
            }
          }
          return { count };
        },
      ),
    },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(prisma),
    ),
  };

  return {
    prisma,
    reports,
    getRoom: (id: string) => rooms.get(id),
    getMatch: (id: string) => matches.find((m) => m.id === id),
    getMemberships: (roomId: string) =>
      memberships.filter((m) => m.roomId === roomId && m.leftAt === null),
    seedCompletedMatch: (opts: {
      roomId: string;
      matchId: string;
      hostId: string;
      guestId: string;
    }) => {
      const now = new Date();
      rooms.set(opts.roomId, {
        id: opts.roomId,
        code: 'RET234',
        hostId: opts.hostId,
        status: 'MATCH_COMPLETED',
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
      matches.push({
        id: opts.matchId,
        roomId: opts.roomId,
        status: 'MATCH_COMPLETED',
        currentRoundNumber: 3,
        playerOneGuestId: opts.hostId,
        playerTwoGuestId: opts.guestId,
        playerOneScore: 210,
        playerTwoScore: 185,
        winnerGuestId: opts.hostId,
        startedAt: new Date(now.getTime() - 180_000),
        completedAt: now,
        rematchRequestedByGuestId: null,
        rematchAcceptedGuestIds: [],
        rematchExpiresAt: null,
        returnRequestedByGuestIds: [],
        returnDeadlineAt: null,
        createdAt: now,
      });
    },
    seedClosedRoomWithReports: (opts: {
      roomId: string;
      closedAt: Date;
      activeReportExpiresAt: Date;
      expiredReportExpiresAt: Date;
    }) => {
      rooms.set(opts.roomId, {
        id: opts.roomId,
        code: 'CLZ234',
        hostId: 'guest_1',
        status: 'LOBBY',
        joinOpen: true,
        difficulty: 'easy',
        rounds: 3,
        roundDurationSeconds: 60,
        lastActivityAt: opts.closedAt,
        closedAt: opts.closedAt,
        createdAt: opts.closedAt,
        updatedAt: opts.closedAt,
      });
      reports.push(
        {
          id: 'rep_active',
          roomId: opts.roomId,
          expiresAt: opts.activeReportExpiresAt,
        },
        {
          id: 'rep_expired',
          roomId: opts.roomId,
          expiresAt: opts.expiredReportExpiresAt,
        },
      );
    },
  };
}

describe('M6.4 Return to Lobby, Room Expiry & Report Retention', () => {
  let db: ReturnType<typeof createInMemoryM64Db>;
  let countdownService: MatchCountdownService;
  let rematchService: MatchRematchService;
  let returnService: MatchReturnService;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  const clients: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryM64Db();
    countdownService = new MatchCountdownService();
    rematchService = new MatchRematchService();
    returnService = new MatchReturnService();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      matchRematchService: rematchService,
      matchReturnService: returnService,
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    returnService.shutdown();
    rematchService.shutdown();
    countdownService.shutdown();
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
    await new Promise((resolve) => setTimeout(resolve, 20));
    return sock;
  }

  it('starts a 5-minute return window when player 1 returns, transitions immediately when player 2 returns, and handles duplicates/late requests', async () => {
    const p1 = await createGuest('RetHost');
    const p2 = await createGuest('RetGuest');
    db.seedCompletedMatch({
      roomId: 'room_ret',
      matchId: 'match_ret',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
    });

    const s1 = await connectSocket(p1.rawToken);
    const s2 = await connectSocket(p2.rawToken);
    const returnEvents: ResultsReturnUpdatedPayload[] = [];
    const roomEvents: RoomUpdatedPayload[] = [];
    s2.on(SOCKET_EVENTS.RESULTS_RETURN_UPDATED, (p) => returnEvents.push(p));
    s2.on(SOCKET_EVENTS.ROOM_UPDATED, (p) => roomEvents.push(p));

    // Player 1 returns -> pending with 5-minute deadline
    const ack1 = await new Promise<SocketAck<ResultsReturnUpdatedPayload>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.RESULTS_RETURN_LOBBY,
          { roomId: 'room_ret' },
          resolve,
        );
      },
    );
    expect(ack1.ok).toBe(true);
    if (ack1.ok) {
      expect(ack1.data.status).toBe('pending');
      expect(ack1.data.returnedGuestIds).toEqual([p1.guest.guestId]);
      expect(ack1.data.expiresAt).not.toBeNull();
    }

    // Duplicate return from player 1 is idempotent
    const dupAck = await new Promise<SocketAck<ResultsReturnUpdatedPayload>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.RESULTS_RETURN_LOBBY,
          { roomId: 'room_ret' },
          resolve,
        );
      },
    );
    expect(dupAck.ok).toBe(true);

    // Player 2 returns within 5 minutes -> both transition to LOBBY immediately
    const ack2 = await new Promise<SocketAck<ResultsReturnUpdatedPayload>>(
      (resolve) => {
        s2.emit(
          SOCKET_EVENTS.RESULTS_RETURN_LOBBY,
          { roomId: 'room_ret' },
          resolve,
        );
      },
    );
    expect(ack2.ok).toBe(true);
    if (ack2.ok) {
      expect(ack2.data.status).toBe('completed');
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(db.getRoom('room_ret')?.status).toBe('LOBBY');
    expect(
      db.getMemberships('room_ret').every((m) => m.isReady === false),
    ).toBe(true);
    expect(returnEvents.some((e) => e.status === 'pending')).toBe(true);
    expect(returnEvents.some((e) => e.status === 'completed')).toBe(true);
    expect(roomEvents.some((e) => e.room.status === 'LOBBY')).toBe(true);

    // Late return request after already in LOBBY is rejected without reversing state
    const lateAck = await new Promise<SocketAck<ResultsReturnUpdatedPayload>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.RESULTS_RETURN_LOBBY,
          { roomId: 'room_ret' },
          resolve,
        );
      },
    );
    expect(lateAck.ok).toBe(false);
    expect(db.getRoom('room_ret')?.status).toBe('LOBBY');
  });

  it('automatically transitions both players to LOBBY at 5-minute deadline and survives server restart/recovery', async () => {
    vi.useFakeTimers();
    const p1 = await createGuest('ExpRet1');
    const p2 = await createGuest('ExpRet2');
    db.seedCompletedMatch({
      roomId: 'room_ret_exp',
      matchId: 'match_ret_exp',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
    });

    const t0 = new Date('2026-12-18T12:00:00.000Z');
    vi.setSystemTime(t0);

    await returnService.requestReturnToLobby(
      p1.guest,
      { roomId: 'room_ret_exp' },
      {
        prisma: db.prisma as never,
        matchCountdownService: countdownService,
        matchRematchService: rematchService,
      },
    );

    // Simulate server restart 2 minutes later: startup & reconnect recovery preserve deadline
    const restartedReturn = new MatchReturnService();
    const restartedRecovery = new MatchRecoveryService();
    const t2m = new Date(t0.getTime() + 120_000);
    vi.setSystemTime(t2m);

    await restartedRecovery.recoverActiveMatchesOnStartup({
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      matchRematchService: rematchService,
      matchReturnService: restartedReturn,
    });

    const rec = await restartedRecovery.getRecoveryState(
      p2.guest,
      'room_ret_exp',
      {
        prisma: db.prisma as never,
        matchCountdownService: countdownService,
        matchRematchService: rematchService,
        matchReturnService: restartedReturn,
      },
    );
    expect(rec.resultsReturn?.status).toBe('pending');
    expect(rec.resultsReturn?.expiresAt).toBe(
      new Date(t0.getTime() + RESULTS_RETURN_TIMEOUT_MS).toISOString(),
    );

    // Advance remaining 3 minutes -> deadline expires and moves room to LOBBY
    await vi.advanceTimersByTimeAsync(RESULTS_RETURN_TIMEOUT_MS - 120_000);
    expect(db.getRoom('room_ret_exp')?.status).toBe('LOBBY');
    expect(db.getMatch('match_ret_exp')?.returnDeadlineAt).toBeNull();

    // Duplicate expireIfDue is a safe no-op
    const dup = await restartedReturn.expireIfDue('room_ret_exp', {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
    });
    expect(dup.expired).toBe(false);

    restartedReturn.shutdown();
  });

  it('purges closed rooms idempotently, clears room-scoped resources, preserves active Reports, and deletes expired Reports', async () => {
    const now = new Date('2026-12-18T14:00:00.000Z');
    db.seedClosedRoomWithReports({
      roomId: 'room_closed',
      closedAt: new Date(now.getTime() - 10 * 60 * 1000),
      activeReportExpiresAt: new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000),
      expiredReportExpiresAt: new Date(now.getTime() - 1000),
    });

    const lifecycle = new RoomLifecycleManager();
    const cleanedRooms: string[] = [];

    const purged = await lifecycle.purgeClosedRooms({
      prisma: db.prisma as never,
      now: () => now,
      onRoomClosedCleanup: (roomId) => cleanedRooms.push(roomId),
    });
    expect(purged).toBe(1);
    expect(cleanedRooms).toEqual(['room_closed']);
    expect(db.getRoom('room_closed')).toBeUndefined();

    // Both reports survived room deletion (roomId set to null)
    expect(db.reports).toHaveLength(2);
    expect(db.reports.every((r) => r.roomId === null)).toBe(true);

    // Cleanup expired reports deletes only rep_expired, keeping rep_active
    const deletedReports = await cleanupExpiredReports({
      prisma: db.prisma as never,
      now: () => now,
    });
    expect(deletedReports).toBe(1);
    expect(db.reports.map((r) => r.id)).toEqual(['rep_active']);

    // Idempotent second run
    expect(
      await lifecycle.purgeClosedRooms({
        prisma: db.prisma as never,
        now: () => now,
      }),
    ).toBe(0);
    expect(
      await cleanupExpiredReports({
        prisma: db.prisma as never,
        now: () => now,
      }),
    ).toBe(0);

    lifecycle.clearAll();
  });
});
