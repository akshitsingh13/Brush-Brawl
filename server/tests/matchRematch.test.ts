import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type GameCountdownPayload,
  type MatchStatus,
  type RematchUpdatedPayload,
  type RoomUpdatedPayload,
  type SocketAck,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import { MatchCountdownService } from '../dist/modules/match/matchCountdown.service.js';
import { MatchRecoveryService } from '../dist/modules/match/matchRecovery.service.js';
import {
  MatchRematchService,
  REMATCH_TIMEOUT_MS,
} from '../dist/modules/match/matchRematch.service.js';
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
  createdAt: Date;
}

function createInMemoryRematchDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
  const matches: StoredMatch[] = [];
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
          where?: { status?: MatchStatus | { in?: MatchStatus[] } };
        } = {}) => {
          const list = Array.from(rooms.values()).filter((r) => {
            if (r.closedAt !== null) return false;
            if (!where?.status) return true;
            if (typeof where.status === 'string') {
              return r.status === where.status;
            }
            if (where.status.in) {
              return where.status.in.includes(r.status);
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
      findFirst: vi.fn(
        async ({ where }: { where: { id?: string; roomId: string } }) => {
          const matching = matches
            .filter(
              (m) =>
                m.roomId === where.roomId && (!where.id || m.id === where.id),
            )
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          return matching[0] ? { ...matching[0] } : null;
        },
      ),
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
            startedAt: Date;
          };
        }) => {
          const created: StoredMatch = {
            id: data.id,
            roomId: data.roomId,
            status: data.status,
            currentRoundNumber: data.currentRoundNumber,
            playerOneGuestId: data.playerOneGuestId,
            playerTwoGuestId: data.playerTwoGuestId,
            playerOneScore: 0,
            playerTwoScore: 0,
            winnerGuestId: null,
            startedAt: data.startedAt,
            completedAt: null,
            rematchRequestedByGuestId: null,
            rematchAcceptedGuestIds: [],
            rematchExpiresAt: null,
            createdAt: new Date(Date.now() + matches.length),
          };
          matches.push(created);
          return { ...created };
        },
      ),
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
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(prisma),
    ),
  };

  return {
    prisma,
    getRoom: (id: string) => rooms.get(id),
    getMatches: (roomId: string) => matches.filter((m) => m.roomId === roomId),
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
        code: 'REM234',
        hostId: opts.hostId,
        status: 'MATCH_COMPLETED',
        joinOpen: false,
        difficulty: 'hard',
        rounds: 5,
        roundDurationSeconds: 90,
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
        currentRoundNumber: 5,
        playerOneGuestId: opts.hostId,
        playerTwoGuestId: opts.guestId,
        playerOneScore: 310,
        playerTwoScore: 280,
        winnerGuestId: opts.hostId,
        startedAt: new Date(now.getTime() - 300_000),
        completedAt: now,
        rematchRequestedByGuestId: null,
        rematchAcceptedGuestIds: [],
        rematchExpiresAt: null,
        createdAt: now,
      });
    },
  };
}

describe('M6.3 MatchRematchService & Socket.IO mutual rematch lifecycle', () => {
  let db: ReturnType<typeof createInMemoryRematchDb>;
  let countdownService: MatchCountdownService;
  let rematchService: MatchRematchService;
  let recoveryService: MatchRecoveryService;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  const clients: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryRematchDb();
    countdownService = new MatchCountdownService();
    rematchService = new MatchRematchService();
    recoveryService = new MatchRecoveryService();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      matchCountdownService: countdownService,
      matchRematchService: rematchService,
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    vi.useRealTimers();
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

  it('allows either player to request, starts one fresh match on mutual accept with reset scores & preserved settings, and rejects outsider', async () => {
    const p1 = await createGuest('RemHost');
    const p2 = await createGuest('RemGuest');
    const outsider = await createGuest('Outsider');
    db.seedCompletedMatch({
      roomId: 'room_1',
      matchId: 'match_1',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
    });

    const s1 = await connectSocket(p1.rawToken);
    const s2 = await connectSocket(p2.rawToken);
    const sOut = await connectSocket(outsider.rawToken);

    const p1Updates: RematchUpdatedPayload[] = [];
    const p2Updates: RematchUpdatedPayload[] = [];
    const countdowns: GameCountdownPayload[] = [];
    s1.on(SOCKET_EVENTS.REMATCH_UPDATED, (p) => p1Updates.push(p));
    s2.on(SOCKET_EVENTS.REMATCH_UPDATED, (p) => p2Updates.push(p));
    s1.on(SOCKET_EVENTS.GAME_COUNTDOWN, (p) => countdowns.push(p));

    // Outsider cannot request rematch
    const outAck = await new Promise<SocketAck<RematchUpdatedPayload>>(
      (resolve) => {
        sOut.emit(
          SOCKET_EVENTS.REMATCH_REQUEST,
          { roomId: 'room_1', action: 'request' },
          resolve,
        );
      },
    );
    expect(outAck.ok).toBe(false);

    // Guest (player 2) initiates Play Again
    const reqAck = await new Promise<SocketAck<RematchUpdatedPayload>>(
      (resolve) => {
        s2.emit(
          SOCKET_EVENTS.REMATCH_REQUEST,
          { roomId: 'room_1', action: 'request' },
          resolve,
        );
      },
    );
    expect(reqAck.ok).toBe(true);
    if (reqAck.ok) {
      expect(reqAck.data.status).toBe('pending');
      expect(reqAck.data.requestedByGuestId).toBe(p2.guest.guestId);
      expect(reqAck.data.acceptedGuestIds).toEqual([p2.guest.guestId]);
    }

    // Duplicate request from initiator is idempotent; conflicting request from p1 is rejected
    const dupReqAck = await new Promise<SocketAck<RematchUpdatedPayload>>(
      (resolve) => {
        s2.emit(
          SOCKET_EVENTS.REMATCH_REQUEST,
          { roomId: 'room_1', action: 'request' },
          resolve,
        );
      },
    );
    expect(dupReqAck.ok).toBe(true);

    const conflictReqAck = await new Promise<SocketAck<RematchUpdatedPayload>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.REMATCH_REQUEST,
          { roomId: 'room_1', action: 'request' },
          resolve,
        );
      },
    );
    expect(conflictReqAck.ok).toBe(false);

    // Recovery during pending rematch returns exact pending state
    const recovered = await recoveryService.getRecoveryState(
      p1.guest,
      'room_1',
      {
        prisma: db.prisma as never,
        matchRematchService: rematchService,
      },
    );
    expect(recovered.rematch?.status).toBe('pending');
    expect(recovered.rematch?.requestedByGuestId).toBe(p2.guest.guestId);

    // Host (player 1) accepts -> starts fresh match & countdown
    const accAck = await new Promise<SocketAck<RematchUpdatedPayload>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.REMATCH_REQUEST,
          { roomId: 'room_1', action: 'accept' },
          resolve,
        );
      },
    );
    expect(accAck.ok).toBe(true);
    if (accAck.ok) {
      expect(accAck.data.status).toBe('accepted');
      expect(accAck.data.acceptedGuestIds).toHaveLength(2);
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
    const roomMatches = db.getMatches('room_1');
    expect(roomMatches).toHaveLength(2);
    expect(roomMatches[1]!.id).not.toBe('match_1');
    expect(roomMatches[1]!.status).toBe('COUNTDOWN');
    expect(roomMatches[1]!.playerOneScore).toBe(0);
    expect(roomMatches[1]!.playerTwoScore).toBe(0);
    expect(db.getRoom('room_1')?.difficulty).toBe('hard');
    expect(db.getRoom('room_1')?.rounds).toBe(5);
    expect(db.getRoom('room_1')?.roundDurationSeconds).toBe(90);
    expect(countdowns).toHaveLength(1);
    expect(p1Updates.some((u) => u.status === 'accepted')).toBe(true);
    expect(p2Updates.some((u) => u.status === 'accepted')).toBe(true);

    // Late/duplicate accept after countdown started is rejected without creating a 3rd match
    const lateAccept = await new Promise<SocketAck<RematchUpdatedPayload>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.REMATCH_REQUEST,
          { roomId: 'room_1', action: 'accept' },
          resolve,
        );
      },
    );
    expect(lateAccept.ok).toBe(false);
    expect(db.getMatches('room_1')).toHaveLength(2);
  });

  it('returns both players to LOBBY when declined', async () => {
    const p1 = await createGuest('DecHost');
    const p2 = await createGuest('DecGuest');
    db.seedCompletedMatch({
      roomId: 'room_dec',
      matchId: 'match_dec',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
    });

    const s1 = await connectSocket(p1.rawToken);
    const s2 = await connectSocket(p2.rawToken);
    const roomUpdates: RoomUpdatedPayload[] = [];
    s1.on(SOCKET_EVENTS.ROOM_UPDATED, (p) => roomUpdates.push(p));

    await new Promise<SocketAck<RematchUpdatedPayload>>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.REMATCH_REQUEST,
        { roomId: 'room_dec', action: 'request' },
        resolve,
      );
    });

    const declineAck = await new Promise<SocketAck<RematchUpdatedPayload>>(
      (resolve) => {
        s2.emit(
          SOCKET_EVENTS.REMATCH_REQUEST,
          { roomId: 'room_dec', action: 'decline' },
          resolve,
        );
      },
    );
    expect(declineAck.ok).toBe(true);
    if (declineAck.ok) {
      expect(declineAck.data.status).toBe('declined');
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(db.getRoom('room_dec')?.status).toBe('LOBBY');
    expect(
      db.getMemberships('room_dec').every((m) => m.isReady === false),
    ).toBe(true);
    expect(roomUpdates.some((u) => u.room.status === 'LOBBY')).toBe(true);
  });

  it('expires pending rematch after 30 seconds, returns both players to LOBBY, and rejects late accept', async () => {
    vi.useFakeTimers();
    const p1 = await createGuest('ExpHost');
    const p2 = await createGuest('ExpGuest');
    db.seedCompletedMatch({
      roomId: 'room_exp',
      matchId: 'match_exp',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
    });

    const emitted: Array<{ event: string; payload: unknown }> = [];
    const fakeIo = {
      to: vi.fn(() => ({
        emit: vi.fn((event: string, payload: unknown) => {
          emitted.push({ event, payload });
        }),
      })),
    } as unknown as TypedSocketServer;

    const now = new Date('2026-12-18T10:00:00.000Z');
    vi.setSystemTime(now);
    await rematchService.handleRematchAction(
      p1.guest,
      { roomId: 'room_exp', action: 'request' },
      {
        prisma: db.prisma as never,
        io: fakeIo,
        matchCountdownService: countdownService,
      },
    );
    expect(db.getMatches('room_exp')[0]?.rematchRequestedByGuestId).toBe(
      p1.guest.guestId,
    );
    expect(db.getMatches('room_exp')[0]?.rematchExpiresAt).not.toBeNull();

    // Advance 30s -> expires and returns to LOBBY
    await vi.advanceTimersByTimeAsync(REMATCH_TIMEOUT_MS);

    expect(db.getRoom('room_exp')?.status).toBe('LOBBY');
    expect(
      emitted.some(
        (e) =>
          e.event === SOCKET_EVENTS.REMATCH_UPDATED &&
          (e.payload as RematchUpdatedPayload).status === 'expired',
      ),
    ).toBe(true);
    expect(db.getMatches('room_exp')[0]?.rematchRequestedByGuestId).toBeNull();
    expect(db.getMatches('room_exp')[0]?.rematchExpiresAt).toBeNull();

    // Late accept after expiry is rejected
    await expect(
      rematchService.handleRematchAction(
        p2.guest,
        { roomId: 'room_exp', action: 'accept' },
        {
          prisma: db.prisma as never,
          io: fakeIo,
          matchCountdownService: countdownService,
          now: () => new Date(now.getTime() + REMATCH_TIMEOUT_MS + 1000),
        },
      ),
    ).rejects.toThrow(/LOBBY|expired|No active rematch/i);
  });

  it('survives server restart while pending, expires deterministically after deadline, and prevents accept vs timeout races', async () => {
    vi.useFakeTimers();
    const p1 = await createGuest('RestartHost');
    const p2 = await createGuest('RestartGuest');
    db.seedCompletedMatch({
      roomId: 'room_rst',
      matchId: 'match_rst',
      hostId: p1.guest.guestId,
      guestId: p2.guest.guestId,
    });

    const t0 = new Date('2026-12-18T11:00:00.000Z');
    await rematchService.handleRematchAction(
      p1.guest,
      { roomId: 'room_rst', action: 'request' },
      {
        prisma: db.prisma as never,
        matchCountdownService: countdownService,
        now: () => t0,
      },
    );

    // Simulate server restart: brand-new MatchRematchService & MatchCountdownService with empty memory
    const restartedRematch = new MatchRematchService();
    const restartedCountdown = new MatchCountdownService();
    const restartedRecovery = new MatchRecoveryService();
    try {
      // 1. Restart 10s later while still pending: startup recovery + getRecoveryState preserve deadline
      const t10 = new Date(t0.getTime() + 10_000);
      await restartedRecovery.recoverActiveMatchesOnStartup({
        prisma: db.prisma as never,
        matchCountdownService: restartedCountdown,
        matchRematchService: restartedRematch,
        now: () => t10,
      });

      const recPending = await restartedRecovery.getRecoveryState(
        p2.guest,
        'room_rst',
        {
          prisma: db.prisma as never,
          matchCountdownService: restartedCountdown,
          matchRematchService: restartedRematch,
          now: () => t10,
        },
      );
      expect(recPending.rematch?.status).toBe('pending');
      expect(recPending.rematch?.expiresAt).toBe(
        new Date(t0.getTime() + REMATCH_TIMEOUT_MS).toISOString(),
      );

      // 2. Concurrent accept + timeout race after accept wins: expireIfDue must not roll back COUNTDOWN
      await Promise.all([
        restartedRematch.handleRematchAction(
          p2.guest,
          { roomId: 'room_rst', action: 'accept' },
          {
            prisma: db.prisma as never,
            matchCountdownService: restartedCountdown,
            now: () => t10,
          },
        ),
        restartedRematch
          .handleRematchAction(
            p2.guest,
            { roomId: 'room_rst', action: 'accept' },
            {
              prisma: db.prisma as never,
              matchCountdownService: restartedCountdown,
              now: () => t10,
            },
          )
          .catch(() => null),
        restartedRematch.expireIfDue('room_rst', {
          prisma: db.prisma as never,
          matchCountdownService: restartedCountdown,
          now: () => new Date(t0.getTime() + REMATCH_TIMEOUT_MS + 1000),
        }),
      ]);

      expect(db.getRoom('room_rst')?.status).toBe('COUNTDOWN');
      expect(db.getMatches('room_rst')).toHaveLength(2);

      // 3. Restart after deadline expires on another room -> returns both players to LOBBY
      db.seedCompletedMatch({
        roomId: 'room_rst_exp',
        matchId: 'match_rst_exp',
        hostId: p1.guest.guestId,
        guestId: p2.guest.guestId,
      });
      await restartedRematch.handleRematchAction(
        p1.guest,
        { roomId: 'room_rst_exp', action: 'request' },
        {
          prisma: db.prisma as never,
          matchCountdownService: restartedCountdown,
          now: () => t0,
        },
      );

      const postExpiryRecovery = new MatchRecoveryService();
      const postExpiryRematch = new MatchRematchService();
      const tAfter = new Date(t0.getTime() + REMATCH_TIMEOUT_MS + 5_000);
      const recExpired = await postExpiryRecovery.getRecoveryState(
        p2.guest,
        'room_rst_exp',
        {
          prisma: db.prisma as never,
          matchCountdownService: restartedCountdown,
          matchRematchService: postExpiryRematch,
          now: () => tAfter,
        },
      );
      expect(recExpired.rematch).toBeNull();
      expect(recExpired.room.status).toBe('LOBBY');
      expect(db.getRoom('room_rst_exp')?.status).toBe('LOBBY');

      // Duplicate expireIfDue is a safe no-op
      const dupExp = await postExpiryRematch.expireIfDue('room_rst_exp', {
        prisma: db.prisma as never,
        matchCountdownService: restartedCountdown,
        now: () => tAfter,
      });
      expect(dupExp.expired).toBe(false);
    } finally {
      restartedRematch.shutdown();
      restartedCountdown.shutdown();
    }
  });
});
