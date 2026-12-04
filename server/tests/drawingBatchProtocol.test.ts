import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DRAWING_MAX_BATCHES_PER_WINDOW,
  DRAWING_MAX_OPS_PER_WINDOW,
  MAX_DRAWING_BATCH_BYTES,
  MAX_DRAWING_BATCH_SIZE,
  MAX_DRAWING_COMMANDS_PER_ROUND,
  SOCKET_EVENTS,
  type DrawingBatchAck,
  type DrawingCommandOperation,
  type DrawingOperationAck,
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

function createInMemoryBatchDb() {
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
    endsAt?: Date | null;
    endedAt?: Date | null;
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
      endsAt:
        params.endsAt === undefined
          ? new Date(Date.now() + 60_000)
          : params.endsAt,
      endedAt: params.endedAt ?? null,
    });
  }

  return {
    prisma,
    rooms,
    matches,
    rounds,
    submissions,
    seedRound,
  };
}

const makeStroke = (seq = 999): DrawingCommandOperation => ({
  type: 'stroke',
  sequence: seq,
  tool: 'brush',
  color: '#242238',
  size: 6,
  opacity: 100,
  points: [
    { x: 0.1, y: 0.2 },
    { x: 0.4, y: 0.5 },
  ],
});

const CLEAR_OP: DrawingCommandOperation = { type: 'clear', sequence: 0 };

function emitBatch(
  sock: Socket,
  payload: unknown,
): Promise<SocketAck<DrawingBatchAck>> {
  return new Promise((resolve) => {
    sock.emit(
      SOCKET_EVENTS.DRAWING_BATCH,
      payload,
      (ack: SocketAck<DrawingBatchAck>) => resolve(ack),
    );
  });
}

function emitSingleOp(
  sock: Socket,
  payload: unknown,
): Promise<SocketAck<DrawingOperationAck>> {
  return new Promise((resolve) => {
    sock.emit(
      SOCKET_EVENTS.DRAWING_OPERATION,
      payload,
      (ack: SocketAck<DrawingOperationAck>) => resolve(ack),
    );
  });
}

describe('M3.6.2 Server-side drawing batch protocol', () => {
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  let db: ReturnType<typeof createInMemoryBatchDb>;
  let drawingStreamService: DrawingStreamService;
  const openSockets: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryBatchDb();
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
      if (sock.connected) {
        sock.disconnect();
      }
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

  it('accepts valid 1-op and 25-op batches, assigns server sequences, preserves privacy, and keeps M3.5 single-op intact', async () => {
    const p1 = await createAuthenticatedSocket('BatchOne');
    const p2 = await createAuthenticatedSocket('BatchTwo');
    db.seedRound({
      roomId: 'room_1',
      code: 'ABCD23',
      matchId: 'match_1',
      roundId: 'round_1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    const p2ReceivedDrawingEvents: unknown[] = [];
    p2.socket.on(SOCKET_EVENTS.DRAWING_OPERATION, (d) =>
      p2ReceivedDrawingEvents.push(d),
    );
    p2.socket.on(SOCKET_EVENTS.DRAWING_SNAPSHOT, (d) =>
      p2ReceivedDrawingEvents.push(d),
    );
    p2.socket.on(SOCKET_EVENTS.DRAWING_BATCH, (d) =>
      p2ReceivedDrawingEvents.push(d),
    );

    // 1. Valid single-operation batch (ignoring client sequence 777)
    const ack1 = await emitBatch(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      operations: [{ clientOperationId: 'b_1', operation: makeStroke(777) }],
    });
    expect(ack1).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'b_1', sequence: 0 }],
      },
    });

    // 2. Maximum-size batch (25 ops)
    const maxItems = Array.from({ length: MAX_DRAWING_BATCH_SIZE }, (_, i) => ({
      clientOperationId: `max_${i}`,
      operation: makeStroke(900 + i),
    }));
    const ack2 = await emitBatch(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      operations: maxItems,
    });
    expect(ack2.ok).toBe(true);
    if (ack2.ok) {
      expect(ack2.data.lastAcceptedSequence).toBe(25);
      expect(ack2.data.accepted).toHaveLength(25);
      expect(ack2.data.accepted[0]).toEqual({
        clientOperationId: 'max_0',
        sequence: 1,
      });
      expect(ack2.data.accepted[24]).toEqual({
        clientOperationId: 'max_24',
        sequence: 25,
      });
    }

    // 3. M3.5 single-op continues seamlessly at sequence 26
    const singleAck = await emitSingleOp(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      clientOperationId: 'single_26',
      operation: CLEAR_OP,
    });
    expect(singleAck).toEqual({
      ok: true,
      data: { clientOperationId: 'single_26', sequence: 26 },
    });

    // 4. Undo + Redo in a batch
    const undoRedoAck = await emitBatch(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      operations: [
        {
          clientOperationId: 'undo_clear',
          operation: {
            type: 'undo',
            sequence: 0,
            targetClientOperationId: 'single_26',
          },
        },
        {
          clientOperationId: 'redo_clear',
          operation: {
            type: 'redo',
            sequence: 0,
            targetClientOperationId: 'single_26',
          },
        },
      ],
    });
    expect(undoRedoAck).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 28,
        accepted: [
          { clientOperationId: 'undo_clear', sequence: 27 },
          { clientOperationId: 'redo_clear', sequence: 28 },
        ],
      },
    });

    expect(p2ReceivedDrawingEvents).toEqual([]);
  });

  it('rejects empty, >25, >128KB payloads, and performs atomic rejection without consuming sequences or rate limits', async () => {
    const p1 = await createAuthenticatedSocket('LimitOne');
    const p2 = await createAuthenticatedSocket('LimitTwo');
    db.seedRound({
      roomId: 'room_2',
      code: 'BCDE34',
      matchId: 'match_2',
      roundId: 'round_2',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    // Empty batch (0)
    const emptyAck = await emitBatch(p1.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      operations: [],
    });
    expect(emptyAck.ok).toBe(false);

    // Oversized batch (26)
    const oversizedAck = await emitBatch(p1.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      operations: Array.from(
        { length: MAX_DRAWING_BATCH_SIZE + 1 },
        (_, i) => ({
          clientOperationId: `ov_${i}`,
          operation: CLEAR_OP,
        }),
      ),
    });
    expect(oversizedAck.ok).toBe(false);

    // >128 KB serialized payload (between 128 KB app limit and 256 KB transport limit)
    const largePoints = Array.from({ length: 2500 }, () => ({
      x: 0.123456789,
      y: 0.987654321,
    }));
    const largeAck = await emitBatch(p1.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      operations: [
        {
          clientOperationId: 'big_1',
          operation: {
            type: 'stroke',
            sequence: 0,
            tool: 'brush',
            color: '#242238',
            size: 6,
            opacity: 100,
            points: largePoints,
          },
        },
        {
          clientOperationId: 'big_2',
          operation: {
            type: 'stroke',
            sequence: 0,
            tool: 'brush',
            color: '#242238',
            size: 6,
            opacity: 100,
            points: largePoints,
          },
        },
      ],
    });
    expect(largeAck.ok).toBe(false);
    if (!largeAck.ok) {
      expect(largeAck.error.code).toBe('VALIDATION_ERROR');
    }
    expect(
      Buffer.byteLength(
        JSON.stringify({
          roomId: 'room_2',
          roundId: 'round_2',
          operations: [{ points: largePoints }, { points: largePoints }],
        }),
        'utf8',
      ),
    ).toBeGreaterThan(MAX_DRAWING_BATCH_BYTES);

    // Atomic rejection: valid op followed by invalid undo target -> 0 ops committed
    const atomicFailAck = await emitBatch(p1.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      operations: [
        { clientOperationId: 'good_first', operation: makeStroke(0) },
        {
          clientOperationId: 'bad_undo',
          operation: {
            type: 'undo',
            sequence: 0,
            targetClientOperationId: 'non_existent',
          },
        },
      ],
    });
    expect(atomicFailAck.ok).toBe(false);
    if (!atomicFailAck.ok) {
      expect(atomicFailAck.error.code).toBe('CONFLICT');
    }
    expect(
      drawingStreamService.getOwnOperations(
        'room_2',
        'round_2',
        p1.guest.guestId,
      ),
    ).toHaveLength(0);

    // Next valid op still starts at sequence 0 (nothing consumed by atomicFailAck)
    const nextAck = await emitBatch(p1.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      operations: [
        { clientOperationId: 'good_first', operation: makeStroke(0) },
      ],
    });
    expect(nextAck).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'good_first', sequence: 0 }],
      },
    });
  });

  it('enforces canonical idempotency, in-batch duplicates, and conflict detection', async () => {
    const p1 = await createAuthenticatedSocket('IdempOne');
    const p2 = await createAuthenticatedSocket('IdempTwo');
    db.seedRound({
      roomId: 'room_3',
      code: 'CDEF45',
      matchId: 'match_3',
      roundId: 'round_3',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    const firstAck = await emitBatch(p1.socket, {
      roomId: 'room_3',
      roundId: 'round_3',
      operations: [
        {
          clientOperationId: 'idem_1',
          operation: {
            type: 'stroke',
            sequence: 10,
            tool: 'brush',
            color: '#242238',
            size: 6,
            opacity: 100,
            points: [{ x: 0.1, y: 0.2 }],
          },
        },
      ],
    });
    expect(firstAck.ok).toBe(true);

    // Retry with reordered point keys { y, x }, uppercase color, and different client sequence
    const retryAck = await emitBatch(p1.socket, {
      roomId: 'room_3',
      roundId: 'round_3',
      operations: [
        {
          clientOperationId: 'idem_1',
          operation: {
            sequence: 99,
            opacity: 100,
            size: 6,
            color: '#242238'.toUpperCase(),
            tool: 'brush',
            type: 'stroke',
            points: [{ y: 0.2, x: 0.1 }],
          },
        },
      ],
    });
    expect(retryAck).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'idem_1', sequence: 0 }],
      },
    });

    // Conflicting reuse of idem_1
    const conflictAck = await emitBatch(p1.socket, {
      roomId: 'room_3',
      roundId: 'round_3',
      operations: [
        { clientOperationId: 'idem_new', operation: CLEAR_OP },
        { clientOperationId: 'idem_1', operation: CLEAR_OP },
      ],
    });
    expect(conflictAck.ok).toBe(false);
    if (!conflictAck.ok) {
      expect(conflictAck.error.code).toBe('CONFLICT');
    }
    // idem_new was NOT committed
    expect(
      drawingStreamService.getOwnOperations(
        'room_3',
        'round_3',
        p1.guest.guestId,
      ),
    ).toHaveLength(1);

    // Duplicate identical ID within the same batch
    const sameBatchDupAck = await emitBatch(p1.socket, {
      roomId: 'room_3',
      roundId: 'round_3',
      operations: [
        { clientOperationId: 'dup_in_batch', operation: CLEAR_OP },
        { clientOperationId: 'dup_in_batch', operation: CLEAR_OP },
      ],
    });
    expect(sameBatchDupAck).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 1,
        accepted: [
          { clientOperationId: 'dup_in_batch', sequence: 1 },
          { clientOperationId: 'dup_in_batch', sequence: 1 },
        ],
      },
    });

    // Duplicate conflicting ID within the same batch -> atomic 409
    const sameBatchConflictAck = await emitBatch(p1.socket, {
      roomId: 'room_3',
      roundId: 'round_3',
      operations: [
        { clientOperationId: 'dup_conflict', operation: CLEAR_OP },
        { clientOperationId: 'dup_conflict', operation: makeStroke(0) },
      ],
    });
    expect(sameBatchConflictAck.ok).toBe(false);
    if (!sameBatchConflictAck.ok) {
      expect(sameBatchConflictAck.error.code).toBe('CONFLICT');
    }
    expect(
      drawingStreamService.getOwnOperations(
        'room_3',
        'round_3',
        p1.guest.guestId,
      ),
    ).toHaveLength(2);
  });

  it('handles concurrent batches, race with lockStream(), early submission isolation, and post-round reconciliation', async () => {
    const p1 = await createAuthenticatedSocket('RaceOne');
    const p2 = await createAuthenticatedSocket('RaceTwo');
    db.seedRound({
      roomId: 'room_4',
      code: 'DEFG56',
      matchId: 'match_4',
      roundId: 'round_4',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    // Two concurrent batches for p1
    const [b1, b2] = await Promise.all([
      emitBatch(p1.socket, {
        roomId: 'room_4',
        roundId: 'round_4',
        operations: [
          { clientOperationId: 'c_1', operation: makeStroke(0) },
          { clientOperationId: 'c_2', operation: makeStroke(1) },
        ],
      }),
      emitBatch(p1.socket, {
        roomId: 'room_4',
        roundId: 'round_4',
        operations: [
          { clientOperationId: 'c_3', operation: makeStroke(2) },
          { clientOperationId: 'c_4', operation: makeStroke(3) },
        ],
      }),
    ]);
    expect(b1.ok).toBe(true);
    expect(b2.ok).toBe(true);
    const allSeqs = [
      ...(b1.ok ? b1.data.accepted.map((a) => a.sequence) : []),
      ...(b2.ok ? b2.data.accepted.map((a) => a.sequence) : []),
    ].sort((a, b) => a - b);
    expect(allSeqs).toEqual([0, 1, 2, 3]);

    // Batch racing with synchronous lockStream()
    let resolveAuth!: () => void;
    const authBarrier = new Promise<void>((resolve) => {
      resolveAuth = resolve;
    });
    const racingBatch = drawingStreamService.acceptBatch(
      p1.guest,
      {
        roomId: 'room_4',
        roundId: 'round_4',
        operations: [{ clientOperationId: 'late_race', operation: CLEAR_OP }],
      },
      {
        roundAuth: {
          authorizeDrawingRound: async () => ({
            roomId: 'room_4',
            roundId: 'round_4',
            matchId: 'match_4',
          }),
          authorizeDrawingRoundForRead: async () => {
            await authBarrier;
            return {
              roomId: 'room_4',
              roundId: 'round_4',
              matchId: 'match_4',
              isWritable: true,
            };
          },
        },
      },
    );
    drawingStreamService.lockStream('room_4', 'round_4', p1.guest.guestId);
    resolveAuth();
    await expect(racingBatch).rejects.toThrow(/locked/i);

    // Retry of accepted c_1 with identical original payload succeeds even after lockStream()
    const lockedRetryAck = await emitBatch(p1.socket, {
      roomId: 'room_4',
      roundId: 'round_4',
      operations: [{ clientOperationId: 'c_1', operation: makeStroke(0) }],
    });
    expect(lockedRetryAck).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 3,
        accepted: [{ clientOperationId: 'c_1', sequence: 0 }],
      },
    });

    // Reusing c_1 with a different canonical payload returns CONFLICT even after lockStream()
    const lockedConflictAck = await emitBatch(p1.socket, {
      roomId: 'room_4',
      roundId: 'round_4',
      operations: [{ clientOperationId: 'c_1', operation: CLEAR_OP }],
    });
    expect(lockedConflictAck.ok).toBe(false);
    if (!lockedConflictAck.ok) {
      expect(lockedConflictAck.error.code).toBe('CONFLICT');
    }

    // Player A submits in DB -> Player B can still draw!
    db.submissions.push({ roundId: 'round_4', guestId: p1.guest.guestId });
    const p2DrawAck = await emitBatch(p2.socket, {
      roomId: 'room_4',
      roundId: 'round_4',
      operations: [{ clientOperationId: 'p2_op', operation: makeStroke(0) }],
    });
    expect(p2DrawAck).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'p2_op', sequence: 0 }],
      },
    });

    // Player B submits -> Player B cannot write new ops
    db.submissions.push({ roundId: 'round_4', guestId: p2.guest.guestId });
    const p2BlockedAck = await emitBatch(p2.socket, {
      roomId: 'room_4',
      roundId: 'round_4',
      operations: [{ clientOperationId: 'p2_new', operation: CLEAR_OP }],
    });
    expect(p2BlockedAck.ok).toBe(false);
    if (!p2BlockedAck.ok) {
      expect(p2BlockedAck.error.code).toBe('CONFLICT');
    }

    // Reconcile existing op in ROUND_RESULT and MATCH_COMPLETED; reject new ops
    const room = db.rooms.get('room_4')!;
    const match = db.matches.get('match_4')!;
    const round = db.rounds.get('round_4')!;
    round.status = 'ENDED';
    for (const status of ['ROUND_RESULT', 'MATCH_COMPLETED'] as const) {
      room.status = status;
      match.status = status;
      const postRoundRetry = await emitBatch(p1.socket, {
        roomId: 'room_4',
        roundId: 'round_4',
        operations: [{ clientOperationId: 'c_2', operation: makeStroke(0) }],
      });
      expect(postRoundRetry).toEqual({
        ok: true,
        data: {
          lastAcceptedSequence: 3,
          accepted: [{ clientOperationId: 'c_2', sequence: 1 }],
        },
      });
      const postRoundNew = await emitBatch(p1.socket, {
        roomId: 'room_4',
        roundId: 'round_4',
        operations: [
          { clientOperationId: `new_${status}`, operation: CLEAR_OP },
        ],
      });
      expect(postRoundNew.ok).toBe(false);
    }
  });

  it('enforces rate limits (batches and ops), 8000-command round cap, and authorization checks', async () => {
    let nowMs = 1_000_000;
    const svc = new DrawingStreamService();
    const p1 = await createAuthenticatedSocket('RateOne');
    const p2 = await createAuthenticatedSocket('RateTwo');
    const outsider = await createAuthenticatedSocket('Outsider');

    db.seedRound({
      roomId: 'room_5',
      code: 'EFGH67',
      matchId: 'match_5',
      roundId: 'round_5',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    // Outsider rejected
    await expect(
      svc.acceptBatch(
        outsider.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: [{ clientOperationId: 'out_1', operation: CLEAR_OP }],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      ),
    ).rejects.toThrow(/active member/i);

    // Wrong room / round rejected
    await expect(
      svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'missing_round',
          operations: [{ clientOperationId: 'wr_1', operation: CLEAR_OP }],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      ),
    ).rejects.toThrow(/not found/i);

    // Invalid state (PENDING round) rejected
    db.rounds.get('round_5')!.status = 'PENDING';
    await expect(
      svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: [{ clientOperationId: 'pend_1', operation: CLEAR_OP }],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      ),
    ).rejects.toThrow(/not started/i);
    db.rounds.get('round_5')!.status = 'ACTIVE';

    // Fail-closed round deadline checks: future endsAt writable; past or null endsAt not writable
    const origEndsAt = db.rounds.get('round_5')!.endsAt;
    db.rounds.get('round_5')!.endsAt = new Date(nowMs - 1);
    await expect(
      svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: [{ clientOperationId: 'past_end', operation: CLEAR_OP }],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      ),
    ).rejects.toThrow(/locked|longer accepting/i);

    db.rounds.get('round_5')!.endsAt = null;
    await expect(
      svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: [{ clientOperationId: 'null_end', operation: CLEAR_OP }],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      ),
    ).rejects.toThrow(/locked|longer accepting/i);
    db.rounds.get('round_5')!.endsAt = origEndsAt;

    // Operation rate limit: 4 batches of 25 = 100 ops accepted; 5th batch rejected
    for (let b = 0; b < 4; b++) {
      await svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: Array.from({ length: 25 }, (_, i) => ({
            clientOperationId: `op_rate_${b}_${i}`,
            operation: CLEAR_OP,
          })),
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      );
    }
    await expect(
      svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: [
            { clientOperationId: 'op_rate_over', operation: CLEAR_OP },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      ),
    ).rejects.toThrow(/rate limit/i);

    // Advance window by 1,001 ms; test batch count limit (20 batches of 1 op)
    nowMs += 1_001;
    for (let b = 0; b < DRAWING_MAX_BATCHES_PER_WINDOW; b++) {
      await svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: [
            { clientOperationId: `batch_rate_${b}`, operation: CLEAR_OP },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      );
    }
    await expect(
      svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: [
            { clientOperationId: 'batch_rate_over', operation: CLEAR_OP },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      ),
    ).rejects.toThrow(/rate limit/i);
    expect(DRAWING_MAX_OPS_PER_WINDOW).toBe(100);

    // Duplicate-only batches consume batch quota (max 20) without consuming operation quota
    nowMs += 1_001;
    const dupItems = Array.from({ length: 25 }, (_, i) => ({
      clientOperationId: `op_rate_0_${i}`,
      operation: CLEAR_OP,
    }));
    for (let b = 0; b < DRAWING_MAX_BATCHES_PER_WINDOW; b++) {
      // 20 batches * 25 ops = 500 ops if counted, but 0 new ops so all 20 succeed
      const dupAck = await svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: dupItems,
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      );
      expect(dupAck.accepted).toHaveLength(25);
    }
    // 21st duplicate-only batch hits the batch rate limit
    await expect(
      svc.acceptBatch(
        p1.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: dupItems,
        },
        { prisma: db.prisma as never, now: () => new Date(nowMs) },
      ),
    ).rejects.toThrow(/rate limit/i);

    // 8000-command round limit (using alternating stroke + undo so drawable count stays 1)
    const capSvc = new DrawingStreamService();
    let capNow = 2_000_000;
    await capSvc.acceptBatch(
      p2.guest,
      {
        roomId: 'room_5',
        roundId: 'round_5',
        operations: [
          { clientOperationId: 'base_stroke', operation: makeStroke(0) },
        ],
      },
      { prisma: db.prisma as never, now: () => new Date(capNow) },
    );
    // 1 command accepted so far; fill remaining 7999 with 20-op batches of undo/redo
    // Total = 1 + 399*20 + 19 = 8000
    let remaining = MAX_DRAWING_COMMANDS_PER_ROUND - 1;
    let isUndoNext = true;
    let cmdIdx = 0;
    while (remaining > 0) {
      capNow += 2_000;
      const batchLen = Math.min(20, remaining);
      const ops: Array<{
        clientOperationId: string;
        operation: DrawingCommandOperation;
      }> = [];
      for (let i = 0; i < batchLen; i++) {
        ops.push({
          clientOperationId: `cap_${cmdIdx++}`,
          operation: {
            type: isUndoNext ? 'undo' : 'redo',
            sequence: 0,
            targetClientOperationId: 'base_stroke',
          },
        });
        isUndoNext = !isUndoNext;
      }
      await capSvc.acceptBatch(
        p2.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: ops,
        },
        { prisma: db.prisma as never, now: () => new Date(capNow) },
      );
      remaining -= batchLen;
    }

    capNow += 2_000;
    // New command at 8001st rejected
    await expect(
      capSvc.acceptBatch(
        p2.guest,
        {
          roomId: 'room_5',
          roundId: 'round_5',
          operations: [
            { clientOperationId: 'cap_overflow', operation: CLEAR_OP },
          ],
        },
        { prisma: db.prisma as never, now: () => new Date(capNow) },
      ),
    ).rejects.toThrow(/8,?000|command limit/i);

    // Retry of existing ID at cap still succeeds
    const capRetry = await capSvc.acceptBatch(
      p2.guest,
      {
        roomId: 'room_5',
        roundId: 'round_5',
        operations: [
          { clientOperationId: 'base_stroke', operation: makeStroke(0) },
        ],
      },
      { prisma: db.prisma as never, now: () => new Date(capNow) },
    );
    expect(capRetry).toEqual({
      lastAcceptedSequence: MAX_DRAWING_COMMANDS_PER_ROUND - 1,
      accepted: [{ clientOperationId: 'base_stroke', sequence: 0 }],
    });
  });
});
