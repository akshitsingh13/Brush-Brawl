import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DEFAULT_HISTORY_LIMIT,
  DRAWING_SNAPSHOT_OP_INTERVAL,
  DRAWING_SNAPSHOT_VERSION,
  MAX_DRAWING_OPERATIONS_REPLAY,
  SOCKET_EVENTS,
  type DrawingCommandOperation,
  type DrawingSyncResponse,
  type MatchStatus,
  type SocketAck,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrawingStreamService } from '../dist/modules/drawing/drawingStream.service.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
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
  playerOneGuestId: string;
  playerTwoGuestId: string;
}

interface StoredRound {
  id: string;
  matchId: string;
  status: 'PENDING' | 'ACTIVE' | 'ENDED';
  endsAt: Date | null;
  endedAt: Date | null;
}

function createInMemorySyncDb() {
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
          data: { lastSeenAt?: Date };
        }) => {
          const g = guests.get(where.id);
          if (!g) throw new Error('Guest not found');
          if (data.lastSeenAt) g.lastSeenAt = data.lastSeenAt;
          return { ...g };
        },
      ),
    },
    room: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const room = rooms.get(where.id);
        if (!room) return null;
        const activeMemberships = memberships
          .filter((m) => m.roomId === room.id && m.leftAt === null)
          .map((m) => ({
            ...m,
            guest: guests.get(m.guestId)!,
          }));
        return { ...room, memberships: activeMemberships };
      }),
    },
    roomMembership: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { guestId: string; leftAt: null; room?: { closedAt?: null } };
        }) => {
          return memberships
            .filter((m) => {
              if (m.guestId !== where.guestId || m.leftAt !== null) {
                return false;
              }
              const r = rooms.get(m.roomId);
              if (!r) return false;
              if (where.room?.closedAt === null && r.closedAt !== null) {
                return false;
              }
              return true;
            })
            .map((m) => ({
              roomId: m.roomId,
              room: { status: rooms.get(m.roomId)!.status },
            }));
        },
      ),
    },
    round: {
      findUnique: vi.fn(
        async ({
          where,
          include,
        }: {
          where: { id: string };
          include?: {
            match?: boolean;
            submissions?: { where?: { guestId?: string } };
          };
        }) => {
          const round = rounds.get(where.id);
          if (!round) return null;
          const match = matches.get(round.matchId);
          if (!match) return null;
          const filterGuestId = include?.submissions?.where?.guestId;
          const matchingSubs = submissions.filter(
            (s) =>
              s.roundId === round.id &&
              (!filterGuestId || s.guestId === filterGuestId),
          );
          return {
            ...round,
            match,
            submissions: matchingSubs,
          };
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

  function seedRound(params: {
    roomId: string;
    code: string;
    matchId: string;
    roundId: string;
    playerOneId: string;
    playerTwoId: string;
    roomStatus?: MatchStatus;
    matchStatus?: MatchStatus;
    roundStatus?: StoredRound['status'];
  }) {
    const now = new Date();
    const roomStatus = params.roomStatus ?? 'ROUND_ACTIVE';
    rooms.set(params.roomId, {
      id: params.roomId,
      code: params.code,
      hostId: params.playerOneId,
      status: roomStatus,
      joinOpen: false,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: now,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    for (const gid of [params.playerOneId, params.playerTwoId]) {
      memberships.push({
        id: `mem_${membershipCounter++}`,
        roomId: params.roomId,
        guestId: gid,
        isReady: true,
        joinedAt: now,
        leftAt: null,
      });
    }
    matches.set(params.matchId, {
      id: params.matchId,
      roomId: params.roomId,
      status: params.matchStatus ?? roomStatus,
      playerOneGuestId: params.playerOneId,
      playerTwoGuestId: params.playerTwoId,
    });
    rounds.set(params.roundId, {
      id: params.roundId,
      matchId: params.matchId,
      status: params.roundStatus ?? 'ACTIVE',
      endsAt: new Date(Date.now() + 60_000),
      endedAt: null,
    });
  }

  return { prisma, rooms, matches, rounds, submissions, seedRound };
}

const makeStroke = (pointCount = 2): DrawingCommandOperation => ({
  type: 'stroke',
  sequence: 0,
  tool: 'brush',
  color: '#242238',
  size: 6,
  opacity: 100,
  points: Array.from({ length: pointCount }, (_, i) => ({
    x: Math.min(1, i * 0.0001),
    y: 0.25,
  })),
});

function emitSync(
  sock: Socket,
  payload: unknown,
): Promise<SocketAck<DrawingSyncResponse>> {
  return new Promise((resolve) => {
    sock.emit(
      SOCKET_EVENTS.DRAWING_SYNC,
      payload,
      (ack: SocketAck<DrawingSyncResponse>) => resolve(ack),
    );
  });
}

describe('M3.6.4 Server-side drawing snapshots and recovery', () => {
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let db: ReturnType<typeof createInMemorySyncDb>;
  let drawingStreamService: DrawingStreamService;
  const openSockets: Socket[] = [];

  beforeEach(async () => {
    db = createInMemorySyncDb();
    drawingStreamService = new DrawingStreamService();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      prisma: db.prisma as never,
      drawingStreamService,
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const address = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    for (const sock of openSockets) {
      if (sock.connected) sock.disconnect();
    }
    openSockets.length = 0;
    await new Promise<void>((resolve) => {
      void io.close(() => resolve());
    });
    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }
  });

  async function createAuthenticatedSocket(username: string) {
    const created = await createGuestSession(
      { username, avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const sock = connectSocketClient(baseUrl, {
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

  it('recovers without a snapshot via full replay (-1) and creates snapshots at the 50-op interval with undo/redo history', async () => {
    const p1 = await createAuthenticatedSocket('SnapOne');
    const p2 = await createAuthenticatedSocket('SnapTwo');
    db.seedRound({
      roomId: 'room_s1',
      code: 'SNAP12',
      matchId: 'match_s1',
      roundId: 'round_s1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    const p2Observed: unknown[] = [];
    p2.socket.on(SOCKET_EVENTS.DRAWING_SNAPSHOT, (d) => p2Observed.push(d));
    p2.socket.on(SOCKET_EVENTS.DRAWING_OPERATION, (d) => p2Observed.push(d));

    // Commit 10 ops (< 50 interval -> no checkpoint snapshot yet)
    await drawingStreamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_s1',
        roundId: 'round_s1',
        operations: Array.from({ length: 10 }, (_, i) => ({
          clientOperationId: `pre_${i}`,
          operation: makeStroke(),
        })),
      },
      { prisma: db.prisma as never },
    );
    expect(
      drawingStreamService.getLatestOwnSnapshot(
        'room_s1',
        'round_s1',
        p1.guest.guestId,
      ),
    ).toBeNull();

    // Recovery without snapshot -> empty snapshot at lastSequence: -1 + 10 subsequent ops
    const noSnapAck = await emitSync(p1.socket, {
      roomId: 'room_s1',
      roundId: 'round_s1',
      lastKnownSequence: -1,
    });
    expect(noSnapAck.ok).toBe(true);
    if (noSnapAck.ok && noSnapAck.data.mode === 'snapshot') {
      expect(noSnapAck.data.snapshot.lastSequence).toBe(-1);
      expect(noSnapAck.data.subsequentOperations).toHaveLength(10);
    }

    // Add 38 more strokes (total 48) + 1 undo + 1 redo = 50 commands (triggers snapshot at seq 49)
    await drawingStreamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_s1',
        roundId: 'round_s1',
        operations: Array.from({ length: 25 }, (_, i) => ({
          clientOperationId: `mid_a_${i}`,
          operation: makeStroke(),
        })),
      },
      { prisma: db.prisma as never },
    );
    await drawingStreamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_s1',
        roundId: 'round_s1',
        operations: [
          ...Array.from({ length: 13 }, (_, i) => ({
            clientOperationId: `mid_b_${i}`,
            operation: makeStroke(),
          })),
          {
            clientOperationId: 'snap_undo',
            operation: {
              type: 'undo',
              sequence: 0,
              targetClientOperationId: 'mid_b_12',
            },
          },
          {
            clientOperationId: 'snap_redo',
            operation: {
              type: 'redo',
              sequence: 0,
              targetClientOperationId: 'mid_b_12',
            },
          },
        ],
      },
      { prisma: db.prisma as never },
    );

    const snap = drawingStreamService.getLatestOwnSnapshot(
      'room_s1',
      'round_s1',
      p1.guest.guestId,
    );
    expect(snap).not.toBeNull();
    expect(snap!.version).toBe(DRAWING_SNAPSHOT_VERSION);
    expect(snap!.lastSequence).toBe(DRAWING_SNAPSHOT_OP_INTERVAL - 1); // 49
    expect(snap!.undoableOperations).toHaveLength(48);
    expect(DEFAULT_HISTORY_LIMIT).toBe(50);
    expect(snap!.baseOperations).toHaveLength(0);

    // Undo 2 ops after snapshot (seq 50, 51) + add 1 stroke (seq 52) -> invalidates redo, keeps 2 ops after snapshot
    await drawingStreamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_s1',
        roundId: 'round_s1',
        operations: [
          {
            clientOperationId: 'post_undo_1',
            operation: {
              type: 'undo',
              sequence: 0,
              targetClientOperationId: 'mid_b_12',
            },
          },
          {
            clientOperationId: 'post_undo_2',
            operation: {
              type: 'undo',
              sequence: 0,
              targetClientOperationId: 'mid_b_11',
            },
          },
        ],
      },
      { prisma: db.prisma as never },
    );

    // Recovery from -1 returns snapshot at seq 49 + 2 subsequent undo operations (50, 51)
    const snapSyncAck = await emitSync(p1.socket, {
      roomId: 'room_s1',
      roundId: 'round_s1',
      lastKnownSequence: -1,
    });
    expect(snapSyncAck.ok).toBe(true);
    if (snapSyncAck.ok && snapSyncAck.data.mode === 'snapshot') {
      expect(snapSyncAck.data.snapshot.lastSequence).toBe(49);
      expect(
        snapSyncAck.data.subsequentOperations.map((o) => o.sequence),
      ).toEqual([50, 51]);
    }

    // Recovery from seq 49 returns contiguous delta [50, 51]
    const deltaSyncAck = await emitSync(p1.socket, {
      roomId: 'room_s1',
      roundId: 'round_s1',
      lastKnownSequence: 49,
    });
    expect(deltaSyncAck.ok).toBe(true);
    if (deltaSyncAck.ok && deltaSyncAck.data.mode === 'delta') {
      expect(deltaSyncAck.data.lastSequence).toBe(51);
      expect(deltaSyncAck.data.operations.map((o) => o.sequence)).toEqual([
        50, 51,
      ]);
    }

    // Future sequence rejected with 409 CONFLICT
    const futureAck = await emitSync(p1.socket, {
      roomId: 'room_s1',
      roundId: 'round_s1',
      lastKnownSequence: 99,
    });
    expect(futureAck.ok).toBe(false);
    if (!futureAck.ok) {
      expect(futureAck.error.code).toBe('CONFLICT');
    }

    // Opponent never saw anything
    expect(p2Observed).toEqual([]);
  });

  it('enforces snapshot size limit, falls back to earlier valid snapshot or full replay on corrupt snapshot, and rejects non-contiguous or over-limit streams', async () => {
    const p1 = await createAuthenticatedSocket('FallOne');
    const p2 = await createAuthenticatedSocket('FallTwo');
    db.seedRound({
      roomId: 'room_f1',
      code: 'FALL12',
      matchId: 'match_f1',
      roundId: 'round_f1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    // 1. Snapshot size > 512 KB skipped without crashing recovery
    // 50 strokes * ~400 points (~14 KB each) > 512 KB total snapshot
    const svc = new DrawingStreamService();
    let nowMs = 1_000_000;
    for (let b = 0; b < 50; b++) {
      nowMs += 2_000;
      await svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_f1',
          roundId: 'round_f1',
          operations: [
            {
              clientOperationId: `heavy_${b}`,
              operation: makeStroke(450),
            },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      );
    }
    // Oversized snapshot was NOT stored, yet full replay recovery still succeeds!
    expect(
      svc.getLatestOwnSnapshot('room_f1', 'round_f1', p1.guest.guestId),
    ).toBeNull();
    const fullFallback = await svc.recoverStream(
      p1.guest,
      { roomId: 'room_f1', roundId: 'round_f1', lastKnownSequence: -1 },
      { prisma: db.prisma as never, now: () => new Date(nowMs) },
    );
    expect(fullFallback.mode).toBe('snapshot');
    if (fullFallback.mode === 'snapshot') {
      expect(fullFallback.snapshot.lastSequence).toBe(-1);
      expect(fullFallback.subsequentOperations).toHaveLength(50);
    }

    // 2. Corrupt latest snapshot falls back to earlier valid snapshot
    const svc2 = new DrawingStreamService();
    let t2 = 2_000_000;
    for (let b = 0; b < 4; b++) {
      t2 += 2_000;
      await svc2.acceptBatch(
        p1.guest,
        {
          roomId: 'room_f1',
          roundId: 'round_f1',
          operations: Array.from({ length: 25 }, (_, i) => ({
            clientOperationId: `s2_${b}_${i}`,
            operation: makeStroke(),
          })),
        },
        { prisma: db.prisma as never, now: () => new Date(t2) },
      );
    }
    // 100 ops -> snapshots at 49 and 99
    const internalStreams = (
      svc2 as unknown as {
        streams: Map<
          string,
          {
            snapshots: Array<{ version: number; lastSequence: number }>;
            recentCommands: Array<{ sequence: number }>;
          }
        >;
      }
    ).streams;
    const streamObj = internalStreams.get(
      `room_f1:round_f1:${p1.guest.guestId}`,
    )!;
    expect(streamObj.snapshots).toHaveLength(2);
    // Corrupt the newest snapshot (at 99) -> should fall back to snapshot at 49 + ops 50..99
    streamObj.snapshots[1]!.version = 999;

    const fallbackAck = await svc2.recoverStream(
      p1.guest,
      { roomId: 'room_f1', roundId: 'round_f1', lastKnownSequence: -1 },
      { prisma: db.prisma as never, now: () => new Date(t2) },
    );
    expect(fallbackAck.mode).toBe('snapshot');
    if (fallbackAck.mode === 'snapshot') {
      expect(fallbackAck.snapshot.lastSequence).toBe(49);
      expect(fallbackAck.subsequentOperations).toHaveLength(50);
      expect(fallbackAck.subsequentOperations[0]!.sequence).toBe(50);
    }

    // 3. Non-contiguous commands (missing sequence) rejected with 409 CONFLICT
    streamObj.snapshots = [];
    streamObj.recentCommands.splice(10, 1);
    await expect(
      svc2.recoverStream(
        p1.guest,
        { roomId: 'room_f1', roundId: 'round_f1', lastKnownSequence: -1 },
        { prisma: db.prisma as never, now: () => new Date(t2) },
      ),
    ).rejects.toThrow(/non-contiguous/i);

    // 4. Replay limit exceeded (> MAX_DRAWING_OPERATIONS_REPLAY without valid snapshot) rejected
    const svc3 = new DrawingStreamService();
    let t3 = 3_000_000;
    for (let h = 0; h < 7; h++) {
      t3 += 2_000;
      await svc3.acceptBatch(
        p1.guest,
        {
          roomId: 'room_f1',
          roundId: 'round_f1',
          operations: [
            {
              clientOperationId: `heavy_cap_${h}`,
              operation: makeStroke(3000),
            },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date(t3) },
      );
    }
    // Add 1994 undo/redo commands (total 2001 > MAX_DRAWING_OPERATIONS_REPLAY); snapshot size > 512 KB so no snapshot is stored
    let remainingUr = 1994;
    let urBatchIdx = 0;
    let undoNext = true;
    while (remainingUr > 0) {
      t3 += 2_000;
      const len = Math.min(20, remainingUr);
      await svc3.acceptBatch(
        p1.guest,
        {
          roomId: 'room_f1',
          roundId: 'round_f1',
          operations: Array.from({ length: len }, (_, i) => {
            const type = undoNext ? 'undo' : 'redo';
            undoNext = !undoNext;
            return {
              clientOperationId: `ur_${urBatchIdx}_${i}`,
              operation: {
                type,
                sequence: 0,
                targetClientOperationId: 'heavy_cap_6',
              },
            };
          }),
        },
        { prisma: db.prisma as never, now: () => new Date(t3) },
      );
      remainingUr -= len;
      urBatchIdx++;
    }
    expect(
      svc3.getLatestOwnSnapshot('room_f1', 'round_f1', p1.guest.guestId),
    ).toBeNull();
    await expect(
      svc3.recoverStream(
        p1.guest,
        { roomId: 'room_f1', roundId: 'round_f1', lastKnownSequence: -1 },
        { prisma: db.prisma as never, now: () => new Date(t3) },
      ),
    ).rejects.toThrow(/replay limit/i);
    expect(MAX_DRAWING_OPERATIONS_REPLAY).toBe(2000);
  });

  it('enforces per-player privacy, locked/post-round read-only recovery, and snapshot cleanup on clearRoom()', async () => {
    const p1 = await createAuthenticatedSocket('PrivOne');
    const p2 = await createAuthenticatedSocket('PrivTwo');
    const outsider = await createAuthenticatedSocket('PrivOut');
    db.seedRound({
      roomId: 'room_p1',
      code: 'PRIV12',
      matchId: 'match_p1',
      roundId: 'round_p1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    await drawingStreamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_p1',
        roundId: 'round_p1',
        operations: [{ clientOperationId: 'p1_only', operation: makeStroke() }],
      },
      { prisma: db.prisma as never },
    );

    // Player 2 syncing recovers ONLY Player 2's empty stream, never Player 1's
    const p2Sync = await emitSync(p2.socket, {
      roomId: 'room_p1',
      roundId: 'round_p1',
      lastKnownSequence: -1,
    });
    expect(p2Sync).toEqual({
      ok: true,
      data: {
        mode: 'delta',
        roomId: 'room_p1',
        roundId: 'round_p1',
        lastSequence: -1,
        operations: [],
      },
    });

    // Outsider rejected
    const outsiderSync = await emitSync(outsider.socket, {
      roomId: 'room_p1',
      roundId: 'round_p1',
      lastKnownSequence: -1,
    });
    expect(outsiderSync.ok).toBe(false);

    // Locked / submitted stream + ROUND_RESULT / MATCH_COMPLETED still allow read-only recovery
    drawingStreamService.lockStream('room_p1', 'round_p1', p1.guest.guestId);
    db.submissions.push({ roundId: 'round_p1', guestId: p1.guest.guestId });
    db.rounds.get('round_p1')!.status = 'ENDED';
    db.rooms.get('room_p1')!.status = 'ROUND_RESULT';
    db.matches.get('match_p1')!.status = 'ROUND_RESULT';

    const postRoundSync = await emitSync(p1.socket, {
      roomId: 'room_p1',
      roundId: 'round_p1',
      lastKnownSequence: -1,
    });
    expect(postRoundSync.ok).toBe(true);
    if (postRoundSync.ok && postRoundSync.data.mode === 'snapshot') {
      expect(postRoundSync.data.subsequentOperations).toHaveLength(1);
    }

    // clearRoom removes streams and snapshots
    drawingStreamService.clearRoom('room_p1');
    expect(drawingStreamService.hasRoomStreams('room_p1')).toBe(false);
    expect(
      drawingStreamService.getLatestOwnSnapshot(
        'room_p1',
        'round_p1',
        p1.guest.guestId,
      ),
    ).toBeNull();
  });
});
