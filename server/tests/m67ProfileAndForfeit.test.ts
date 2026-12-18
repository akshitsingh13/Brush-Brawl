import { SOCKET_EVENTS } from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/middleware/errorHandler.js';
import { updateGuestProfile } from '../src/modules/guest/guest.service.js';
import { leaveRoom } from '../src/modules/rooms/rooms.service.js';

describe('M6.7 Guest profile editing and active-match Leave Game forfeit', () => {
  it('updates guest profile in LOBBY, enforces room uniqueness, and emits room:updated', async () => {
    let storedUsername = 'HostOld';
    let storedAvatar = 'brush';
    let roomStatus = 'LOBBY';
    const emitted: Array<{ event: string; payload: unknown }> = [];

    const mockIo = {
      to: () => ({
        emit: (event: string, payload: unknown) => {
          emitted.push({ event, payload });
        },
      }),
    };

    const makeRoomRecord = () => ({
      id: 'room_1',
      code: 'ABC234',
      hostId: 'guest_1',
      status: roomStatus,
      joinOpen: true,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: new Date(),
      closedAt: null,
      createdAt: new Date(),
      memberships: [
        {
          guestId: 'guest_1',
          isReady: false,
          guest: {
            id: 'guest_1',
            username: storedUsername,
            avatar: storedAvatar,
          },
        },
        {
          guestId: 'guest_2',
          isReady: false,
          guest: {
            id: 'guest_2',
            username: 'OpponentOne',
            avatar: 'pencil',
          },
        },
      ],
    });

    const prisma = {
      roomMembership: {
        findMany: async () => [{ roomId: 'room_1' }],
      },
      room: {
        findUnique: async () => makeRoomRecord(),
      },
      guest: {
        update: async ({
          data,
        }: {
          data: { username: string; avatar: string };
        }) => {
          storedUsername = data.username;
          storedAvatar = data.avatar;
          return {
            id: 'guest_1',
            username: storedUsername,
            avatar: storedAvatar,
          };
        },
      },
      $transaction: async <T>(cb: (tx: unknown) => Promise<T>) => cb(prisma),
    };

    const result = await updateGuestProfile(
      { guestId: 'guest_1', username: 'HostOld', avatar: 'brush' },
      { username: 'HostNew', avatar: 'palette' },
      {
        prisma: prisma as never,
        io: mockIo as never,
      },
    );

    expect(result.guest).toEqual({
      guestId: 'guest_1',
      username: 'HostNew',
      avatar: 'palette',
    });
    expect(result.room?.players[0]?.username).toBe('HostNew');
    expect(result.room?.players[0]?.avatar).toBe('palette');
    expect(emitted.some((e) => e.event === SOCKET_EVENTS.ROOM_UPDATED)).toBe(
      true,
    );

    // Reject duplicate username in the same room (case-insensitive)
    await expect(
      updateGuestProfile(
        { guestId: 'guest_1', username: 'HostNew', avatar: 'palette' },
        { username: 'opponentone', avatar: 'palette' },
        { prisma: prisma as never },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // Reject profile editing outside LOBBY
    roomStatus = 'ROUND_ACTIVE';
    await expect(
      updateGuestProfile(
        { guestId: 'guest_1', username: 'HostNew', avatar: 'palette' },
        { username: 'HostNew2', avatar: 'crayon' },
        { prisma: prisma as never },
      ),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('forfeits an active match when a player calls leaveRoom, notifies the opponent, and handles duplicate calls', async () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    let matchStatus = 'ROUND_ACTIVE';
    let roomStatus = 'ROUND_ACTIVE';
    let roomHostId = 'guest_1';
    let winnerGuestId: string | null = null;
    let guest1LeftAt: Date | null = null;
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const socketsLeave = vi.fn(async () => undefined);

    const mockIo = {
      to: () => ({
        emit: (event: string, payload: unknown) => {
          emitted.push({ event, payload });
        },
      }),
      in: () => ({
        socketsLeave,
      }),
    };

    const makeRoomRecord = () => ({
      id: 'room_1',
      code: 'ABC234',
      hostId: roomHostId,
      status: roomStatus,
      joinOpen: false,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: now,
      closedAt: null,
      createdAt: now,
      memberships: [
        ...(guest1LeftAt === null
          ? [
              {
                guestId: 'guest_1',
                isReady: true,
                guest: {
                  id: 'guest_1',
                  username: 'PlayerOne',
                  avatar: 'brush',
                },
              },
            ]
          : []),
        {
          guestId: 'guest_2',
          isReady: true,
          guest: {
            id: 'guest_2',
            username: 'PlayerTwo',
            avatar: 'pencil',
          },
        },
      ],
    });

    const prisma = {
      room: {
        findUnique: async () => makeRoomRecord(),
        update: async ({
          data,
        }: {
          data: { status?: string; hostId?: string };
        }) => {
          if (data.status) {
            roomStatus = data.status;
          }
          if (data.hostId) {
            roomHostId = data.hostId;
          }
          return {
            ...makeRoomRecord(),
            hostId: roomHostId,
            status: roomStatus,
          };
        },
      },
      roomMembership: {
        findUnique: async () => ({ roomId: 'room_1', guestId: 'guest_1' }),
        update: async () => {
          guest1LeftAt = now;
          return {};
        },
        updateMany: async () => ({ count: 0 }),
      },
      match: {
        findFirst: async () => ({
          id: 'match_1',
          roomId: 'room_1',
          status: matchStatus,
          currentRoundNumber: 1,
          playerOneGuestId: 'guest_1',
          playerTwoGuestId: 'guest_2',
          playerOneScore: 60,
          playerTwoScore: 55,
          winnerGuestId,
        }),
        update: async ({
          data,
        }: {
          data: { status: string; winnerGuestId: string | null };
        }) => {
          matchStatus = data.status;
          winnerGuestId = data.winnerGuestId;
          return {};
        },
      },
      $transaction: async <T>(cb: (tx: unknown) => Promise<T>) => cb(prisma),
    };

    const res1 = await leaveRoom(
      { guestId: 'guest_1', username: 'PlayerOne', avatar: 'brush' },
      'room_1',
      {
        prisma: prisma as never,
        io: mockIo as never,
        now: () => now,
      },
    );

    expect(res1.closed).toBe(false);
    expect(res1.room?.status).toBe('MATCH_COMPLETED');
    expect(matchStatus).toBe('MATCH_COMPLETED');
    expect(winnerGuestId).toBe('guest_2');
    expect(socketsLeave).toHaveBeenCalledTimes(1);

    const matchResultEmit = emitted.find(
      (e) => e.event === SOCKET_EVENTS.MATCH_RESULT,
    );
    expect(matchResultEmit).toBeDefined();
    expect(matchResultEmit?.payload).toMatchObject({
      roomId: 'room_1',
      matchId: 'match_1',
      status: 'MATCH_COMPLETED',
      winnerGuestId: 'guest_2',
    });

    // Duplicate leaveRoom call is idempotent and does not re-emit MATCH_RESULT
    const prevEmitCount = emitted.length;
    const res2 = await leaveRoom(
      { guestId: 'guest_1', username: 'PlayerOne', avatar: 'brush' },
      'room_1',
      {
        prisma: prisma as never,
        io: mockIo as never,
        now: () => now,
      },
    );
    expect(res2.closed).toBe(false);
    expect(emitted.length).toBe(prevEmitCount);
  });
});
