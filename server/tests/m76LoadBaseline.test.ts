import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SOCKET_EVENTS,
  type DrawingCommandOperation,
} from '@draw-battle/shared';
import { io as ioc, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { DrawingStreamService } from '../src/modules/drawing/drawingStream.service.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  hashSessionToken,
} from '../src/modules/guest/guest.tokens.js';
import { RoomLifecycleManager } from '../src/modules/rooms/roomLifecycle.manager.js';
import { createSocketServer } from '../src/sockets/index.js';

function makeStrokeOp(sequence: number): DrawingCommandOperation {
  return {
    sequence,
    type: 'stroke',
    tool: 'brush',
    color: '#242238',
    size: 6,
    opacity: 100,
    points: [
      { x: 0.1, y: 0.2 },
      { x: 0.4, y: 0.6 },
      { x: 0.8, y: 0.7 },
    ],
  };
}

function percentile(sorted: ReadonlyArray<number>, p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx]!;
}

describe('M7.6 Realistic multi-room Socket.IO load baseline', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('handles 10 concurrent rooms (20 simultaneous Socket.IO players) sending batched drawing ops with 0 failures', async () => {
    const ROOM_COUNT = 10;
    const PLAYERS_PER_ROOM = 2;
    const BATCHES_PER_PLAYER = 5;
    const OPS_PER_BATCH = 5;

    const guestsByHash = new Map<
      string,
      { id: string; username: string; avatar: string; lastSeenAt: Date }
    >();
    const membershipByGuest = new Map<string, string>();
    const roomsById = new Map<
      string,
      {
        id: string;
        code: string;
        hostId: string;
        status: string;
        memberships: Array<{
          guestId: string;
          isReady: boolean;
          guest: { id: string; username: string; avatar: string };
        }>;
      }
    >();

    for (let r = 0; r < ROOM_COUNT; r++) {
      const roomId = `load_room_${r}`;
      const memberships: Array<{
        guestId: string;
        isReady: boolean;
        guest: { id: string; username: string; avatar: string };
      }> = [];
      for (let p = 0; p < PLAYERS_PER_ROOM; p++) {
        const guestId = `load_guest_${r}_${p}`;
        const rawToken = `tok_${r}_${p}`;
        const guest = {
          id: guestId,
          username: `Load_${r}_${p}`,
          avatar: 'brush',
          lastSeenAt: new Date(),
        };
        guestsByHash.set(hashSessionToken(rawToken), guest);
        membershipByGuest.set(guestId, roomId);
        memberships.push({
          guestId,
          isReady: true,
          leftAt: null,
          guest: { id: guestId, username: guest.username, avatar: 'brush' },
        });
      }
      roomsById.set(roomId, {
        id: roomId,
        code: `LD${String(r).padStart(4, '0')}`,
        hostId: `load_guest_${r}_0`,
        status: 'ROUND_ACTIVE',
        memberships,
      });
    }

    const prismaMock = {
      guest: {
        findUnique: async ({
          where,
        }: {
          where: { sessionTokenHash: string };
        }) => guestsByHash.get(where.sessionTokenHash) ?? null,
        update: async ({ where }: { where: { id: string } }) => {
          for (const g of guestsByHash.values()) {
            if (g.id === where.id) {
              return g;
            }
          }
          return null;
        },
      },
      roomMembership: {
        findMany: async ({ where }: { where: { guestId: string } }) => {
          const rid = membershipByGuest.get(where.guestId);
          return rid ? [{ roomId: rid }] : [];
        },
        findUnique: async ({
          where,
        }: {
          where: { roomId_guestId: { roomId: string; guestId: string } };
        }) => {
          const rid = membershipByGuest.get(where.roomId_guestId.guestId);
          if (rid !== where.roomId_guestId.roomId) {
            return null;
          }
          return {
            roomId: rid,
            guestId: where.roomId_guestId.guestId,
            leftAt: null,
          };
        },
      },
      room: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          const r = roomsById.get(where.id);
          return r ? { ...r, closedAt: null } : null;
        },
      },
      round: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          const idx = where.id.replace('load_round_', '');
          const roomId = `load_room_${idx}`;
          const room = roomsById.get(roomId);
          if (!room) {
            return null;
          }
          return {
            id: where.id,
            status: 'ACTIVE',
            roundNumber: 1,
            endedAt: null,
            endsAt: new Date(Date.now() + 60_000),
            matchId: `load_match_${idx}`,
            match: {
              id: `load_match_${idx}`,
              roomId,
              status: 'ROUND_ACTIVE',
              playerOneGuestId: `load_guest_${idx}_0`,
              playerTwoGuestId: `load_guest_${idx}_1`,
            },
            submissions: [],
          };
        },
      },
    };

    const lifecycleManager = new RoomLifecycleManager();
    const drawingStreamService = new DrawingStreamService();
    const app = createApp({
      isProduction: false,
      prisma: prismaMock as never,
      lifecycleManager,
    });
    const httpServer = http.createServer(app);
    const io = createSocketServer(httpServer, {
      clientOrigin: 'http://localhost:5173',
      prisma: prismaMock as never,
      lifecycleManager,
      drawingStreamService,
    });

    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', resolve),
    );
    const { port } = httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const sockets: Socket[] = [];
    cleanups.push(async () => {
      for (const s of sockets) {
        s.disconnect();
      }
      drawingStreamService.clearAll();
      lifecycleManager.clearAll();
      await new Promise<void>((resolve) => io.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });

    const heapBeforeMb = process.memoryUsage().heapUsed / (1024 * 1024);
    const startMs = Date.now();
    const latenciesMs: number[] = [];
    let connectFailures = 0;
    let ackFailures = 0;

    // Connect all 20 clients concurrently
    await Promise.all(
      Array.from({ length: ROOM_COUNT * PLAYERS_PER_ROOM }, async (_, idx) => {
        const r = Math.floor(idx / PLAYERS_PER_ROOM);
        const p = idx % PLAYERS_PER_ROOM;
        const socket = ioc(baseUrl, {
          transports: ['websocket'],
          extraHeaders: {
            Cookie: `${GUEST_SESSION_COOKIE_NAME}=tok_${r}_${p}`,
          },
        });
        sockets.push(socket);
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', () => resolve());
          socket.once('connect_error', (err) => {
            connectFailures += 1;
            reject(err);
          });
        });
      }),
    );

    // Emit concurrent drawing batches across all 10 rooms
    await Promise.all(
      sockets.map(async (socket, idx) => {
        const r = Math.floor(idx / PLAYERS_PER_ROOM);
        const roomId = `load_room_${r}`;
        const roundId = `load_round_${r}`;

        for (let b = 0; b < BATCHES_PER_PLAYER; b++) {
          const ops = Array.from({ length: OPS_PER_BATCH }, (_, k) => ({
            clientOperationId: `op_${idx}_${b}_${k}`,
            operation: makeStrokeOp(b * OPS_PER_BATCH + k),
          }));
          const t0 = performance.now();
          const ack = await new Promise<{ ok?: boolean; error?: unknown }>(
            (resolve) => {
              socket.emit(
                SOCKET_EVENTS.DRAWING_BATCH,
                {
                  roomId,
                  roundId,
                  operations: ops,
                },
                (response: { ok?: boolean; error?: unknown }) =>
                  resolve(response ?? {}),
              );
            },
          );
          latenciesMs.push(performance.now() - t0);
          if (!ack.ok) {
            if (ackFailures === 0) {
              console.warn('[m7.6 first ack error]', ack.error);
            }
            ackFailures += 1;
          }
        }
      }),
    );

    const durationMs = Date.now() - startMs;
    const heapAfterMb = process.memoryUsage().heapUsed / (1024 * 1024);
    latenciesMs.sort((a, b) => a - b);
    const p50 = percentile(latenciesMs, 50);
    const p95 = percentile(latenciesMs, 95);

    console.info(
      `[m7.6 load baseline] rooms=${ROOM_COUNT} players=${sockets.length} batches=${latenciesMs.length} durationMs=${durationMs} p50Ms=${p50.toFixed(2)} p95Ms=${p95.toFixed(2)} heapDeltaMb=${(heapAfterMb - heapBeforeMb).toFixed(2)}`,
    );

    expect(connectFailures).toBe(0);
    expect(ackFailures).toBe(0);
    expect(latenciesMs).toHaveLength(
      ROOM_COUNT * PLAYERS_PER_ROOM * BATCHES_PER_PLAYER,
    );
    expect(p95).toBeLessThan(1000);
  });
});
