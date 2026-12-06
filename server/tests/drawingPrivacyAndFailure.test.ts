import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DRAWING_SNAPSHOT_OP_INTERVAL,
  SOCKET_EVENTS,
  type DrawingBatchAck,
  type DrawingBatchPayload,
  type DrawingCommandOperation,
  type DrawingSyncPayload,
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

function createInMemoryPrivacyDb() {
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
          data: Partial<StoredGuest>;
        }) => {
          const existing = guests.get(where.id);
          if (!existing) {
            throw new Error(`Guest ${where.id} not found`);
          }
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
          .map((m) => ({
            ...m,
            guest: guests.get(m.guestId)!,
          }));
        return {
          ...room,
          memberships: activeMemberships,
        };
      }),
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
          memberships.filter(
            (m) =>
              (where.guestId === undefined || m.guestId === where.guestId) &&
              (where.leftAt === undefined || m.leftAt === null),
          ),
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
          if (!round) {
            return null;
          }
          const match = matches.get(round.matchId);
          if (!match) {
            return null;
          }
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
    drawingSubmission: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: {
            roundId_guestId: { roundId: string; guestId: string };
          };
        }) =>
          submissions.find(
            (s) =>
              s.roundId === where.roundId_guestId.roundId &&
              s.guestId === where.roundId_guestId.guestId,
          ) ?? null,
      ),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(prisma),
    ),
  };

  function seedRound(params: {
    roomId: string;
    code: string;
    matchId: string;
    roundId: string;
    playerOneId: string;
    playerTwoId: string;
  }) {
    const now = new Date();
    rooms.set(params.roomId, {
      id: params.roomId,
      code: params.code,
      hostId: params.playerOneId,
      status: 'ROUND_ACTIVE',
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
        roomId: params.roomId,
        guestId: params.playerOneId,
        isReady: true,
        joinedAt: now,
        leftAt: null,
      },
      {
        id: `mem_${membershipCounter++}`,
        roomId: params.roomId,
        guestId: params.playerTwoId,
        isReady: true,
        joinedAt: now,
        leftAt: null,
      },
    );
    matches.set(params.matchId, {
      id: params.matchId,
      roomId: params.roomId,
      status: 'ROUND_ACTIVE',
      playerOneGuestId: params.playerOneId,
      playerTwoGuestId: params.playerTwoId,
    });
    rounds.set(params.roundId, {
      id: params.roundId,
      matchId: params.matchId,
      status: 'ACTIVE',
      endsAt: new Date(Date.now() + 60_000),
      endedAt: null,
    });
  }

  return { prisma, seedRound };
}

function makeStroke(
  seq = 0,
  color = '#242238',
  xOffset = 0.1234,
): DrawingCommandOperation {
  return {
    type: 'stroke',
    sequence: seq,
    tool: 'brush',
    color,
    size: 8,
    opacity: 100,
    points: [
      { x: xOffset, y: 0.25 },
      { x: Math.min(0.95, xOffset + 0.1), y: 0.35 },
    ],
  };
}

function emitBatch(
  socket: Socket,
  payload: DrawingBatchPayload,
): Promise<SocketAck<DrawingBatchAck>> {
  return new Promise((resolve) => {
    socket.emit(
      SOCKET_EVENTS.DRAWING_BATCH,
      payload,
      (ack: SocketAck<DrawingBatchAck>) => resolve(ack),
    );
  });
}

function emitSync(
  socket: Socket,
  payload: DrawingSyncPayload,
): Promise<SocketAck<DrawingSyncResponse>> {
  return new Promise((resolve) => {
    socket.emit(
      SOCKET_EVENTS.DRAWING_SYNC,
      payload,
      (ack: SocketAck<DrawingSyncResponse>) => resolve(ack),
    );
  });
}

describe('M3.8 Server drawing privacy and failure integration', () => {
  let db: ReturnType<typeof createInMemoryPrivacyDb>;
  let drawingStreamService: DrawingStreamService;
  let httpServer: HttpServer;
  let io: TypedSocketServer;
  let baseUrl: string;
  const clientSockets: Socket[] = [];

  beforeEach(async () => {
    db = createInMemoryPrivacyDb();
    drawingStreamService = new DrawingStreamService();
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      clientOrigin: 'http://localhost:5173',
      prisma: db.prisma as never,
      drawingStreamService,
    });

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    for (const s of clientSockets) {
      s.disconnect();
    }
    clientSockets.length = 0;
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
    vi.restoreAllMocks();
  });

  async function connectGuestSocket(username: string) {
    const session = await createGuestSession(
      { username, avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const socket = await connectWithToken(session.rawToken);
    return { guest: session.guest, sessionToken: session.rawToken, socket };
  }

  async function connectWithToken(sessionToken: string) {
    const socket = connectSocketClient(baseUrl, {
      transports: ['websocket'],
      autoConnect: false,
      extraHeaders: {
        cookie: `${GUEST_SESSION_COOKIE_NAME}=${sessionToken}`,
      },
    });
    clientSockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Socket connect timed out')),
        5000,
      );
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      socket.connect();
    });
    return socket;
  }

  it('isolates concurrent active drawing streams and snapshots per player', async () => {
    const p1 = await connectGuestSocket('PrivP1');
    const p2 = await connectGuestSocket('PrivP2');
    db.seedRound({
      roomId: 'room_1',
      code: 'PRIV01',
      matchId: 'match_1',
      roundId: 'round_1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    const totalOps = DRAWING_SNAPSHOT_OP_INTERVAL + 2; // 52 ops -> snapshot at 50 + 2 subsequent
    for (let offset = 0; offset < totalOps; offset += 25) {
      const count = Math.min(25, totalOps - offset);
      const p1Batch = Array.from({ length: count }, (_, idx) => ({
        clientOperationId: `p1_op_${offset + idx}`,
        operation: makeStroke(offset + idx, '#112233', 0.1),
      }));
      const p2Batch = Array.from({ length: count }, (_, idx) => ({
        clientOperationId: `p2_op_${offset + idx}`,
        operation: makeStroke(offset + idx, '#445566', 0.7),
      }));
      expect(
        (
          await emitBatch(p1.socket, {
            roomId: 'room_1',
            roundId: 'round_1',
            operations: p1Batch,
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await emitBatch(p2.socket, {
            roomId: 'room_1',
            roundId: 'round_1',
            operations: p2Batch,
          })
        ).ok,
      ).toBe(true);
    }

    const sync1 = await emitSync(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      lastKnownSequence: -1,
    });
    const sync2 = await emitSync(p2.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      lastKnownSequence: -1,
    });

    expect(sync1.ok).toBe(true);
    expect(sync2.ok).toBe(true);
    if (sync1.ok && sync1.data.mode === 'snapshot') {
      expect(sync1.data.snapshot.guestId).toBe(p1.guest.guestId);
      expect(sync1.data.snapshot.lastSequence).toBe(49);
      expect(sync1.data.subsequentOperations).toHaveLength(2);
      const ids1 = [
        ...sync1.data.snapshot.undoableOperations.map(
          (o) => o.clientOperationId,
        ),
        ...sync1.data.subsequentOperations.map((o) => o.clientOperationId),
      ];
      expect(ids1.every((id) => id.startsWith('p1_op_'))).toBe(true);
    } else {
      throw new Error('Expected snapshot recovery for p1');
    }

    if (sync2.ok && sync2.data.mode === 'snapshot') {
      expect(sync2.data.snapshot.guestId).toBe(p2.guest.guestId);
      expect(sync2.data.snapshot.lastSequence).toBe(49);
      expect(sync2.data.subsequentOperations).toHaveLength(2);
      const ids2 = [
        ...sync2.data.snapshot.undoableOperations.map(
          (o) => o.clientOperationId,
        ),
        ...sync2.data.subsequentOperations.map((o) => o.clientOperationId),
      ];
      expect(ids2.every((id) => id.startsWith('p2_op_'))).toBe(true);
    } else {
      throw new Error('Expected snapshot recovery for p2');
    }
  });

  it('prevents an authorized room member from accessing another room or cross-room round drawing data', async () => {
    const p1 = await connectGuestSocket('Room1Host');
    const p2 = await connectGuestSocket('Room1Guest');
    const p3 = await connectGuestSocket('Room2Host');
    const p4 = await connectGuestSocket('Room2Guest');

    db.seedRound({
      roomId: 'room_1',
      code: 'ROOM1A',
      matchId: 'match_1',
      roundId: 'round_1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });
    db.seedRound({
      roomId: 'room_2',
      code: 'ROOM2B',
      matchId: 'match_2',
      roundId: 'round_2',
      playerOneId: p3.guest.guestId,
      playerTwoId: p4.guest.guestId,
    });

    const p3Ack = await emitBatch(p3.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      operations: [
        { clientOperationId: 'r2_secret', operation: makeStroke(0, '#9900ff') },
      ],
    });
    expect(p3Ack.ok).toBe(true);

    // P1 (valid member of room_1) attempts to sync or mutate room_2
    const crossRoomSync = await emitSync(p1.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      lastKnownSequence: -1,
    });
    expect(crossRoomSync.ok).toBe(false);

    const crossRoomBatch = await emitBatch(p1.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      operations: [{ clientOperationId: 'hijack', operation: makeStroke(0) }],
    });
    expect(crossRoomBatch.ok).toBe(false);

    // P1 attempts cross-room roundId spoofing inside room_1
    const crossRoundSync = await emitSync(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_2',
      lastKnownSequence: -1,
    });
    expect(crossRoundSync.ok).toBe(false);

    // P3's room_2 stream remains completely untouched at sequence 0
    const p3Verify = await emitSync(p3.socket, {
      roomId: 'room_2',
      roundId: 'round_2',
      lastKnownSequence: -1,
    });
    expect(p3Verify.ok).toBe(true);
    if (p3Verify.ok && p3Verify.data.mode === 'delta') {
      expect(p3Verify.data.operations.map((o) => o.clientOperationId)).toEqual([
        'r2_secret',
      ]);
    }
  });

  it('exposes no drawing data to opponent sockets, ACKs, errors, or server logs', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const p1 = await connectGuestSocket('LeakP1');
    const p2 = await connectGuestSocket('LeakP2');
    db.seedRound({
      roomId: 'room_1',
      code: 'LEAK12',
      matchId: 'match_1',
      roundId: 'round_1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    const p2Events: Array<{ event: string; args: unknown[] }> = [];
    p2.socket.onAny((event, ...args) => {
      p2Events.push({ event, args });
    });

    const secretColor = '#abcdef';
    const secretX = 0.7777;
    const validAck = await emitBatch(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      operations: [
        {
          clientOperationId: 'secret_op_1',
          operation: makeStroke(0, secretColor, secretX),
        },
      ],
    });
    expect(validAck).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'secret_op_1', sequence: 0 }],
      },
    });
    expect(JSON.stringify(validAck)).not.toContain(secretColor);
    expect(JSON.stringify(validAck)).not.toContain(String(secretX));

    // Conflicting duplicate ID & malformed batch must not leak drawing payloads in errors
    const conflictAck = await emitBatch(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      operations: [
        {
          clientOperationId: 'secret_op_1',
          operation: makeStroke(0, '#fedcba', 0.8888),
        },
      ],
    });
    expect(conflictAck.ok).toBe(false);
    expect(JSON.stringify(conflictAck)).not.toContain(secretColor);
    expect(JSON.stringify(conflictAck)).not.toContain('#fedcba');
    expect(JSON.stringify(conflictAck)).not.toContain('0.8888');

    const malformedAck = await emitBatch(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      operations: [],
    });
    expect(malformedAck.ok).toBe(false);

    await new Promise((r) => setTimeout(r, 30));
    expect(p2Events).toEqual([]);

    const allLogs = [
      ...infoSpy.mock.calls.flat(),
      ...errorSpy.mock.calls.flat(),
    ]
      .map((item) => JSON.stringify(item))
      .join('\n');
    expect(allLogs).not.toContain(secretColor);
    expect(allLogs).not.toContain(String(secretX));
    expect(allLogs).not.toContain('secret_op_1');
  });

  it('rejects replaced tab sockets on both drawing:batch and drawing:sync while active tab continues safely', async () => {
    const p1 = await connectGuestSocket('TabHost');
    const p2 = await connectGuestSocket('TabOpp');
    db.seedRound({
      roomId: 'room_1',
      code: 'TABS12',
      matchId: 'match_1',
      roundId: 'round_1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    const p2DrawingEvents: string[] = [];
    p2.socket.onAny((event) => {
      if (event.startsWith('drawing:')) {
        p2DrawingEvents.push(event);
      }
    });

    const replacedPromise = new Promise<unknown>((resolve) => {
      p1.socket.once(SOCKET_EVENTS.SESSION_REPLACED, resolve);
    });
    const disconnectPromise = new Promise<void>((resolve) => {
      p1.socket.once('disconnect', () => resolve());
    });
    const tab2 = await connectWithToken(p1.sessionToken);
    await expect(replacedPromise).resolves.toEqual({
      reason: 'duplicate_tab',
    });
    await disconnectPromise;
    expect(p1.socket.connected).toBe(false);

    // Active tab2 can draw and sync normally
    const tab2Batch = await emitBatch(tab2, {
      roomId: 'room_1',
      roundId: 'round_1',
      operations: [{ clientOperationId: 'tab2_op', operation: makeStroke(0) }],
    });
    expect(tab2Batch).toEqual({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'tab2_op', sequence: 0 }],
      },
    });

    const tab2Sync = await emitSync(tab2, {
      roomId: 'room_1',
      roundId: 'round_1',
      lastKnownSequence: -1,
    });
    expect(tab2Sync.ok).toBe(true);
    if (tab2Sync.ok && tab2Sync.data.mode === 'delta') {
      expect(tab2Sync.data.operations.map((o) => o.clientOperationId)).toEqual([
        'tab2_op',
      ]);
    }
    expect(p2DrawingEvents).toEqual([]);
  });

  it('rejects invalid or out-of-range lastKnownSequence on drawing:sync without corrupting stream state', async () => {
    const p1 = await connectGuestSocket('SeqP1');
    const p2 = await connectGuestSocket('SeqP2');
    db.seedRound({
      roomId: 'room_1',
      code: 'SEQ123',
      matchId: 'match_1',
      roundId: 'round_1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
    });

    const ack = await emitBatch(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      operations: [
        { clientOperationId: 's0', operation: makeStroke(0, '#111111', 0.1) },
        { clientOperationId: 's1', operation: makeStroke(1, '#222222', 0.2) },
        { clientOperationId: 's2', operation: makeStroke(2, '#333333', 0.3) },
      ],
    });
    expect(ack.ok).toBe(true);

    const negativeInvalid = await emitSync(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      lastKnownSequence: -2,
    });
    expect(negativeInvalid.ok).toBe(false);

    const aheadInvalid = await emitSync(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      lastKnownSequence: 99,
    });
    expect(aheadInvalid.ok).toBe(false);

    // Stream remains intact and recovers contiguously from -1
    const fullRecover = await emitSync(p1.socket, {
      roomId: 'room_1',
      roundId: 'round_1',
      lastKnownSequence: -1,
    });
    expect(fullRecover.ok).toBe(true);
    if (fullRecover.ok && fullRecover.data.mode === 'delta') {
      expect(fullRecover.data.lastSequence).toBe(2);
      expect(
        fullRecover.data.operations.map((o) => o.clientOperationId),
      ).toEqual(['s0', 's1', 's2']);
    }
  });
});
