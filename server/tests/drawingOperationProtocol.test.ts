import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  MAX_DRAWING_OPERATIONS_REPLAY,
  SOCKET_EVENTS,
  type DrawingOperation,
  type DrawingOperationAck,
  type MatchStatus,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPrismaRoundAuthorizationContext,
  DrawingStreamService,
} from '../dist/modules/drawing/drawingStream.service.js';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import { RoomLifecycleManager } from '../dist/modules/rooms/roomLifecycle.manager.js';
import { leaveRoom } from '../dist/modules/rooms/rooms.service.js';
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

function createInMemoryDrawingDb() {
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
            lastSeenAt: Date;
          };
        }) => {
          const now = new Date();
          const record: StoredGuest = {
            id: `guest_${guestCounter++}`,
            username: data.username,
            avatar: data.avatar,
            sessionTokenHash: data.sessionTokenHash,
            createdAt: now,
            updatedAt: now,
            lastSeenAt: data.lastSeenAt,
          };
          guests.set(record.id, record);
          return { ...record };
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
          const existing = guests.get(where.id);
          if (!existing) throw new Error('Guest not found');
          const updated = { ...existing, lastSeenAt: data.lastSeenAt };
          guests.set(existing.id, updated);
          return { ...updated };
        },
      ),
    },
    room: {
      findUnique: vi.fn(
        async ({
          where,
          include,
        }: {
          where: { id?: string; code?: string };
          include?: {
            memberships?:
              | { where?: { leftAt?: null }; include?: { guest?: boolean } }
              | boolean;
          };
        }) => {
          let found: StoredRoom | null = null;
          for (const room of rooms.values()) {
            if (where.id && room.id === where.id) {
              found = room;
              break;
            }
            if (where.code && room.code === where.code && !room.closedAt) {
              found = room;
              break;
            }
          }
          if (!found) return null;

          const activeMemberships = memberships
            .filter(
              (m) =>
                m.roomId === found!.id &&
                (typeof include?.memberships === 'object' &&
                include.memberships.where?.leftAt === null
                  ? m.leftAt === null
                  : true),
            )
            .map((m) => ({
              ...m,
              guest: guests.get(m.guestId)!,
            }));

          return {
            ...found,
            memberships: activeMemberships,
          };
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
          const room = rooms.get(where.id);
          if (!room) throw new Error('Room not found');
          Object.assign(room, data);
          const activeMemberships = memberships
            .filter((m) => m.roomId === room.id && m.leftAt === null)
            .map((m) => ({
              ...m,
              guest: guests.get(m.guestId)!,
            }));
          return { ...room, memberships: activeMemberships };
        },
      ),
    },
    roomMembership: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            guestId: string;
            leftAt: null;
            room?: { closedAt?: null };
          };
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
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { roomId_guestId: { roomId: string; guestId: string } };
          data: { leftAt?: Date | null; isReady?: boolean };
        }) => {
          const found = memberships.find(
            (m) =>
              m.roomId === where.roomId_guestId.roomId &&
              m.guestId === where.roomId_guestId.guestId,
          );
          if (!found) throw new Error('Membership not found');
          if (data.leftAt !== undefined) found.leftAt = data.leftAt;
          if (data.isReady !== undefined) found.isReady = data.isReady;
          return { ...found };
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

  function seedActiveRound(params: {
    roomId: string;
    code: string;
    matchId: string;
    roundId: string;
    playerOneId: string;
    playerTwoId: string;
    status?: MatchStatus;
    roundStatus?: StoredRound['status'];
    endsAt?: Date | null;
    endedAt?: Date | null;
  }) {
    const now = new Date();
    rooms.set(params.roomId, {
      id: params.roomId,
      code: params.code,
      hostId: params.playerOneId,
      status: params.status ?? 'ROUND_ACTIVE',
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
      status: params.status ?? 'ROUND_ACTIVE',
      playerOneGuestId: params.playerOneId,
      playerTwoGuestId: params.playerTwoId,
    });
    rounds.set(params.roundId, {
      id: params.roundId,
      matchId: params.matchId,
      status: params.roundStatus ?? 'ACTIVE',
      endsAt: params.endsAt ?? new Date(Date.now() + 60_000),
      endedAt: params.endedAt ?? null,
    });
  }

  return {
    prisma,
    rooms,
    rounds,
    submissions,
    memberships,
    seedActiveRound,
  };
}

const STROKE_OP: DrawingOperation = {
  type: 'stroke',
  sequence: 99,
  tool: 'brush',
  color: '#242238',
  size: 6,
  opacity: 100,
  points: [
    { x: 0.1, y: 0.2 },
    { x: 0.5, y: 0.6 },
  ],
};

const SHAPE_OP: DrawingOperation = {
  type: 'shape',
  sequence: 42,
  tool: 'rectangle',
  color: '#ef4444',
  size: 4,
  opacity: 80,
  shapeMode: 'both',
  shapeThickness: 4,
  start: { x: 0.2, y: 0.2 },
  end: { x: 0.8, y: 0.8 },
};

const CLEAR_OP: DrawingOperation = {
  type: 'clear',
  sequence: 7,
};

describe('M3.5 Drawing operation protocol', () => {
  let activeHttpServer: HttpServer | null = null;
  let activeIo: TypedSocketServer | null = null;
  const activeClients: Socket[] = [];
  let db: ReturnType<typeof createInMemoryDrawingDb>;
  let drawingStreamService: DrawingStreamService;
  let lifecycleManager: RoomLifecycleManager;

  beforeEach(() => {
    db = createInMemoryDrawingDb();
    drawingStreamService = new DrawingStreamService();
    lifecycleManager = new RoomLifecycleManager();
  });

  afterEach(async () => {
    lifecycleManager.clearAll();
    while (activeClients.length > 0) {
      activeClients.pop()?.disconnect();
    }
    const io = activeIo;
    const httpServer = activeHttpServer;
    activeIo = null;
    activeHttpServer = null;
    if (io) {
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
    if (httpServer && httpServer.listening) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  async function startDrawingSocketServer() {
    const httpServer = createServer();
    const io = createSocketServer(httpServer, {
      prisma: db.prisma as unknown as Parameters<
        typeof createSocketServer
      >[1]['prisma'],
      drawingStreamService,
      lifecycleManager,
    });
    activeHttpServer = httpServer;
    activeIo = io;
    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const { port } = httpServer.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${port}`, io };
  }

  async function createAndConnectGuest(baseUrl: string, username: string) {
    const session = await createGuestSession(
      { username, avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const socket = connectSocketClient(baseUrl, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: {
        cookie: `${GUEST_SESSION_COOKIE_NAME}=${session.rawToken}`,
      },
    });
    activeClients.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', resolve);
      socket.on('connect_error', reject);
      socket.connect();
    });
    return { guest: session.guest, rawToken: session.rawToken, socket };
  }

  it('accepts valid stroke, shape, and clear operations with server-assigned sequences and keeps opponent private', async () => {
    const { baseUrl } = await startDrawingSocketServer();
    const p1 = await createAndConnectGuest(baseUrl, 'Draw_P1');
    const p2 = await createAndConnectGuest(baseUrl, 'Draw_P2');

    db.seedActiveRound({
      roomId: 'room_draw',
      code: 'ABCD23',
      matchId: 'match_1',
      roundId: 'round_1',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
      status: 'ROUND_ACTIVE',
    });

    // Reconnect both so they join room:<roomId>
    p1.socket.disconnect();
    p2.socket.disconnect();
    const s1 = connectSocketClient(baseUrl, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: { cookie: `${GUEST_SESSION_COOKIE_NAME}=${p1.rawToken}` },
    });
    const s2 = connectSocketClient(baseUrl, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: { cookie: `${GUEST_SESSION_COOKIE_NAME}=${p2.rawToken}` },
    });
    activeClients.push(s1, s2);
    await Promise.all([
      new Promise<void>((res, rej) => {
        s1.on('connect', res);
        s1.on('connect_error', rej);
        s1.connect();
      }),
      new Promise<void>((res, rej) => {
        s2.on('connect', res);
        s2.on('connect_error', rej);
        s2.connect();
      }),
    ]);

    const opponentReceived: unknown[] = [];
    s2.on(SOCKET_EVENTS.DRAWING_OPERATION, (op) => opponentReceived.push(op));

    const emitOp = (
      sock: Socket,
      clientOperationId: string,
      operation: DrawingOperation,
    ) =>
      new Promise<{
        ok: boolean;
        data?: DrawingOperationAck;
        error?: { code: string };
      }>((resolve) => {
        sock.emit(
          SOCKET_EVENTS.DRAWING_OPERATION,
          {
            roomId: 'room_draw',
            roundId: 'round_1',
            clientOperationId,
            operation,
          },
          resolve,
        );
      });

    // 1. Stroke -> server assigns sequence 0 (overwriting client sequence 99)
    const ack0 = await emitOp(s1, 'op_stroke_1', STROKE_OP);
    expect(ack0).toEqual({
      ok: true,
      data: { sequence: 0, clientOperationId: 'op_stroke_1' },
    });

    // 2. Shape -> server assigns sequence 1
    const ack1 = await emitOp(s1, 'op_shape_1', SHAPE_OP);
    expect(ack1).toEqual({
      ok: true,
      data: { sequence: 1, clientOperationId: 'op_shape_1' },
    });

    // 3. Clear -> server assigns sequence 2
    const ack2 = await emitOp(s1, 'op_clear_1', CLEAR_OP);
    expect(ack2).toEqual({
      ok: true,
      data: { sequence: 2, clientOperationId: 'op_clear_1' },
    });

    // 4. Duplicate retry with identical payload -> idempotent sequence 1
    const dupAck = await emitOp(s1, 'op_shape_1', {
      ...SHAPE_OP,
      sequence: 777,
    });
    expect(dupAck).toEqual({
      ok: true,
      data: { sequence: 1, clientOperationId: 'op_shape_1' },
    });

    // 5. Same clientOperationId with different payload -> 409 CONFLICT
    const conflictAck = await emitOp(s1, 'op_shape_1', CLEAR_OP);
    expect(conflictAck.ok).toBe(false);
    expect(conflictAck.error?.code).toBe('CONFLICT');

    // Stored stream has exactly 3 operations with sequences 0, 1, 2
    const stored = drawingStreamService.getOwnOperations(
      'room_draw',
      'round_1',
      p1.guest.guestId,
    );
    expect(stored.map((o) => o.sequence)).toEqual([0, 1, 2]);
    expect(
      drawingStreamService.getOwnOperations(
        'room_draw',
        'round_1',
        p2.guest.guestId,
      ),
    ).toEqual([]);

    // Opponent received ZERO drawing:operation events during ROUND_ACTIVE
    await new Promise((r) => setTimeout(r, 30));
    expect(opponentReceived).toHaveLength(0);
  });

  it('rejects invalid schemas, unauthorized members, non-participants, wrong rooms/rounds, wrong states, expired rounds, and locked/submitted streams', async () => {
    const { baseUrl } = await startDrawingSocketServer();
    const p1 = await createAndConnectGuest(baseUrl, 'Auth_P1');
    const p2 = await createAndConnectGuest(baseUrl, 'Auth_P2');
    const outsider = await createAndConnectGuest(baseUrl, 'Auth_Out');

    db.seedActiveRound({
      roomId: 'room_auth',
      code: 'EFGH45',
      matchId: 'match_auth',
      roundId: 'round_auth',
      playerOneId: p1.guest.guestId,
      playerTwoId: p2.guest.guestId,
      status: 'ROUND_ACTIVE',
    });

    // 1. Invalid schema (out-of-range coordinate)
    const badSchemaAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      p1.socket.emit(
        SOCKET_EVENTS.DRAWING_OPERATION,
        {
          roomId: 'room_auth',
          roundId: 'round_auth',
          clientOperationId: 'bad_1',
          operation: { ...STROKE_OP, points: [{ x: 1.5, y: 0.2 }] },
        },
        resolve,
      );
    });
    expect(badSchemaAck.ok).toBe(false);
    expect(badSchemaAck.error?.code).toBe('VALIDATION_ERROR');

    // 2. Non-member outsider rejected
    const outsiderAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      outsider.socket.emit(
        SOCKET_EVENTS.DRAWING_OPERATION,
        {
          roomId: 'room_auth',
          roundId: 'round_auth',
          clientOperationId: 'out_1',
          operation: STROKE_OP,
        },
        resolve,
      );
    });
    expect(outsiderAck.ok).toBe(false);
    expect(outsiderAck.error?.code).toBe('FORBIDDEN');

    // 3. Wrong roundId rejected (fail closed)
    const wrongRoundAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      p1.socket.emit(
        SOCKET_EVENTS.DRAWING_OPERATION,
        {
          roomId: 'room_auth',
          roundId: 'missing_round',
          clientOperationId: 'wrong_r',
          operation: STROKE_OP,
        },
        resolve,
      );
    });
    expect(wrongRoundAck.ok).toBe(false);
    expect(wrongRoundAck.error?.code).toBe('NOT_FOUND');

    // 4. Wrong match state (LOBBY / EVALUATING) rejected
    db.rooms.get('room_auth')!.status = 'LOBBY';
    const lobbyAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      p1.socket.emit(
        SOCKET_EVENTS.DRAWING_OPERATION,
        {
          roomId: 'room_auth',
          roundId: 'round_auth',
          clientOperationId: 'lobby_1',
          operation: STROKE_OP,
        },
        resolve,
      );
    });
    expect(lobbyAck.ok).toBe(false);
    expect(lobbyAck.error?.code).toBe('CONFLICT');
    db.rooms.get('room_auth')!.status = 'ROUND_ACTIVE';

    // 5. Expired round rejected
    db.rounds.get('round_auth')!.endsAt = new Date(Date.now() - 1000);
    const expiredAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      p1.socket.emit(
        SOCKET_EVENTS.DRAWING_OPERATION,
        {
          roomId: 'room_auth',
          roundId: 'round_auth',
          clientOperationId: 'exp_1',
          operation: STROKE_OP,
        },
        resolve,
      );
    });
    expect(expiredAck.ok).toBe(false);
    expect(expiredAck.error?.code).toBe('CONFLICT');
    db.rounds.get('round_auth')!.endsAt = new Date(Date.now() + 60_000);

    // 6. Submitted player rejected via Prisma submission record & via stream lock
    db.submissions.push({
      roundId: 'round_auth',
      guestId: p1.guest.guestId,
    });
    const submittedAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      p1.socket.emit(
        SOCKET_EVENTS.DRAWING_OPERATION,
        {
          roomId: 'room_auth',
          roundId: 'round_auth',
          clientOperationId: 'sub_1',
          operation: STROKE_OP,
        },
        resolve,
      );
    });
    expect(submittedAck.ok).toBe(false);
    expect(submittedAck.error?.code).toBe('CONFLICT');

    // 7. Production Prisma context fails closed when non-participant is in room
    const roundAuth = createPrismaRoundAuthorizationContext(db.prisma as never);
    db.memberships.push({
      id: 'mem_extra',
      roomId: 'room_auth',
      guestId: outsider.guest.guestId,
      isReady: false,
      joinedAt: new Date(),
      leftAt: null,
    });
    await expect(
      roundAuth.authorizeDrawingRound(
        outsider.guest,
        'room_auth',
        'round_auth',
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
  });

  it('enforces stream limits, handles concurrent submissions without duplicate sequences, and respects disconnect vs terminal cleanup', async () => {
    const p1 = (
      await createGuestSession(
        { username: 'Limit_P1', avatar: 'brush' },
        undefined,
        { prisma: db.prisma as never },
      )
    ).guest;
    const p2 = (
      await createGuestSession(
        { username: 'Limit_P2', avatar: 'pencil' },
        undefined,
        { prisma: db.prisma as never },
      )
    ).guest;

    db.seedActiveRound({
      roomId: 'room_lim',
      code: 'JKLM67',
      matchId: 'match_lim',
      roundId: 'round_lim',
      playerOneId: p1.guestId,
      playerTwoId: p2.guestId,
      status: 'SUDDEN_DEATH',
    });

    // Concurrent submissions receive strictly unique sequential numbers
    const concurrentResults = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        drawingStreamService.acceptOperation(
          p1,
          {
            roomId: 'room_lim',
            roundId: 'round_lim',
            clientOperationId: `conc_${idx}`,
            operation: { ...CLEAR_OP, sequence: 0 },
          },
          { prisma: db.prisma as never },
        ),
      ),
    );
    expect(concurrentResults.map((r) => r.sequence)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);

    // Fill up to MAX_DRAWING_OPERATIONS_REPLAY (2000) and verify 2001st is rejected
    for (let i = 10; i < MAX_DRAWING_OPERATIONS_REPLAY; i++) {
      drawingStreamService.appendAuthorizedOperation({
        roomId: 'room_lim',
        roundId: 'round_lim',
        guestId: p1.guestId,
        clientOperationId: `fill_${i}`,
        operation: CLEAR_OP,
      });
    }
    expect(() =>
      drawingStreamService.appendAuthorizedOperation({
        roomId: 'room_lim',
        roundId: 'round_lim',
        guestId: p1.guestId,
        clientOperationId: 'overflow',
        operation: CLEAR_OP,
      }),
    ).toThrow(/Maximum drawing operation limit/);
    expect(
      drawingStreamService.getOwnOperations(
        'room_lim',
        'round_lim',
        p1.guestId,
      ),
    ).toHaveLength(MAX_DRAWING_OPERATIONS_REPLAY);

    // Stream lock rejects subsequent appends synchronously
    drawingStreamService.appendAuthorizedOperation({
      roomId: 'room_lim',
      roundId: 'round_lim',
      guestId: p2.guestId,
      clientOperationId: 'p2_op_0',
      operation: STROKE_OP,
    });
    drawingStreamService.lockStream('room_lim', 'round_lim', p2.guestId);
    expect(() =>
      drawingStreamService.appendAuthorizedOperation({
        roomId: 'room_lim',
        roundId: 'round_lim',
        guestId: p2.guestId,
        clientOperationId: 'p2_op_1',
        operation: CLEAR_OP,
      }),
    ).toThrow(/already been submitted/);

    // Leaving while room remains open preserves remaining player's stream
    await leaveRoom(p1, 'room_lim', {
      prisma: db.prisma as never,
      drawingStreamService,
      lifecycleManager,
    });
    expect(drawingStreamService.hasRoomStreams('room_lim')).toBe(true);

    // Terminal room closure (last player leaves) clears all streams for room_lim
    await leaveRoom(p2, 'room_lim', {
      prisma: db.prisma as never,
      drawingStreamService,
      lifecycleManager,
    });
    expect(drawingStreamService.hasRoomStreams('room_lim')).toBe(false);
  });
});
