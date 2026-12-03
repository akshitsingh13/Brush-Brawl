import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  REPORT_RETENTION_DAYS,
  createReportResponseSchema,
  roomResponseSchema,
  type GuestIdentity,
} from '@draw-battle/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { createApp } from '../src/app.js';
import type { GuestPrismaClient } from '../src/modules/guest/guest.service.js';
import {
  createReport,
  type ReportsPrismaClient,
} from '../src/modules/reports/reports.service.js';
import { HostTransferStore } from '../src/modules/rooms/hostTransfer.store.js';
import {
  JoinRequestStore,
  LOBBY_INACTIVITY_TTL_MS,
} from '../src/modules/rooms/joinRequests.store.js';
import { LobbyChatStore } from '../src/modules/rooms/lobbyChat.store.js';
import { RoomLifecycleManager } from '../src/modules/rooms/roomLifecycle.manager.js';
import {
  kickPlayer,
  leaveRoom,
  regenerateRoomCode,
  requestJoinRoom,
  sendLobbyChatMessage,
  setPlayerReady,
  type RoomsPrismaClient,
} from '../src/modules/rooms/rooms.service.js';
import {
  createSocketServer,
  type TypedSocketServer,
} from '../src/sockets/index.js';

interface StoredGuest {
  id: string;
  username: string;
  avatar: string;
  sessionTokenHash: string;
  createdAt: Date;
  updatedAt: Date;
  lastSeenAt: Date;
}

interface StoredRoom {
  id: string;
  code: string;
  hostId: string;
  status: string;
  joinOpen: boolean;
  difficulty: string;
  rounds: number;
  roundDurationSeconds: number;
  lastActivityAt: Date;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredMembership {
  id: string;
  roomId: string;
  guestId: string;
  isReady: boolean;
  joinedAt: Date;
  leftAt: Date | null;
}

interface StoredReport {
  id: string;
  roomId: string;
  reporterGuestId: string;
  reportedGuestId: string;
  messageId: string;
  reason: string;
  reportedMessageText: string;
  contextJson: unknown;
  expiresAt: Date;
  createdAt: Date;
}

function createInMemoryPrisma() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships = new Map<string, StoredMembership>();
  const reports = new Map<string, StoredReport>();
  const roomLocks = new Map<string, Promise<void>>();
  let nextGuestId = 1;
  let nextRoomId = 1;
  let nextMembershipId = 1;
  let nextReportId = 1;

  function buildMembershipsInclude(
    roomId: string,
    include?: {
      where?: { leftAt?: null };
      include?: { guest?: unknown };
    },
  ) {
    return Array.from(memberships.values())
      .filter((m) => m.roomId === roomId)
      .filter((m) =>
        include?.where?.leftAt === null ? m.leftAt === null : true,
      )
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
      .map((m) => {
        const guest = guests.get(m.guestId);
        if (include?.include?.guest) {
          return {
            ...m,
            guest: guest
              ? {
                  id: guest.id,
                  username: guest.username,
                  avatar: guest.avatar,
                }
              : undefined,
          };
        }
        return { ...m };
      });
  }

  const roomDelegate = {
    findFirst: vi.fn(
      async ({
        where,
        include,
      }: {
        where: {
          code?: string;
          closedAt?: null;
          memberships?: { some?: { guestId?: string; leftAt?: null } };
        };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
      }) => {
        const match = Array.from(rooms.values()).find((room) => {
          if (where.code !== undefined && room.code !== where.code) {
            return false;
          }
          if (where.closedAt === null && room.closedAt !== null) {
            return false;
          }
          if (where.memberships?.some) {
            const targetGuestId = where.memberships.some.guestId;
            const requireActive = where.memberships.some.leftAt === null;
            const hasMembership = Array.from(memberships.values()).some(
              (m) =>
                m.roomId === room.id &&
                (targetGuestId === undefined || m.guestId === targetGuestId) &&
                (!requireActive || m.leftAt === null),
            );
            if (!hasMembership) {
              return false;
            }
          }
          return true;
        });

        if (!match) {
          return null;
        }
        return {
          ...match,
          memberships: include?.memberships
            ? buildMembershipsInclude(match.id, include.memberships)
            : undefined,
        };
      },
    ),
    findUnique: vi.fn(
      async ({
        where,
        include,
      }: {
        where: { id: string };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
      }) => {
        const room = rooms.get(where.id);
        if (!room) {
          return null;
        }
        return {
          ...room,
          memberships: include?.memberships
            ? buildMembershipsInclude(room.id, include.memberships)
            : undefined,
        };
      },
    ),
    findMany: vi.fn(async () => []),
    create: vi.fn(
      async ({
        data,
        include,
      }: {
        data: {
          code: string;
          hostId: string;
          status: string;
          joinOpen: boolean;
          difficulty: string;
          rounds: number;
          roundDurationSeconds: number;
          lastActivityAt?: Date;
          memberships?: { create: { guestId: string; isReady: boolean } };
        };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
      }) => {
        const now = new Date();
        const room: StoredRoom = {
          id: `room_${nextRoomId++}`,
          code: data.code,
          hostId: data.hostId,
          status: data.status,
          joinOpen: data.joinOpen,
          difficulty: data.difficulty,
          rounds: data.rounds,
          roundDurationSeconds: data.roundDurationSeconds,
          lastActivityAt: data.lastActivityAt ?? now,
          closedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        rooms.set(room.id, room);

        if (data.memberships?.create) {
          const m = data.memberships.create;
          memberships.set(`${room.id}:${m.guestId}`, {
            id: `mem_${nextMembershipId++}`,
            roomId: room.id,
            guestId: m.guestId,
            isReady: m.isReady,
            joinedAt: now,
            leftAt: null,
          });
        }

        return {
          ...room,
          memberships: include?.memberships
            ? buildMembershipsInclude(room.id, include.memberships)
            : undefined,
        };
      },
    ),
    update: vi.fn(
      async ({
        where,
        data,
        include,
      }: {
        where: { id: string };
        data: {
          hostId?: string;
          code?: string;
          joinOpen?: boolean;
          difficulty?: string;
          rounds?: number;
          roundDurationSeconds?: number;
          closedAt?: Date | null;
          lastActivityAt?: Date;
        };
        include?: {
          memberships?: {
            where?: { leftAt?: null };
            include?: { guest?: unknown };
          };
        };
      }) => {
        const room = rooms.get(where.id);
        if (!room) {
          throw new Error(`Room ${where.id} not found`);
        }
        if (data.hostId !== undefined) room.hostId = data.hostId;
        if (data.code !== undefined) room.code = data.code;
        if (data.joinOpen !== undefined) room.joinOpen = data.joinOpen;
        if (data.difficulty !== undefined) room.difficulty = data.difficulty;
        if (data.rounds !== undefined) room.rounds = data.rounds;
        if (data.roundDurationSeconds !== undefined) {
          room.roundDurationSeconds = data.roundDurationSeconds;
        }
        if (data.closedAt !== undefined) room.closedAt = data.closedAt;
        if (data.lastActivityAt !== undefined) {
          room.lastActivityAt = data.lastActivityAt;
        }
        room.updatedAt = new Date();
        return {
          ...room,
          memberships: include?.memberships
            ? buildMembershipsInclude(room.id, include.memberships)
            : undefined,
        };
      },
    ),
  };

  const roomMembershipDelegate = {
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          guestId: string;
          leftAt?: null;
          room?: { closedAt?: null };
        };
      }) => {
        return Array.from(memberships.values())
          .filter((m) => m.guestId === where.guestId)
          .filter((m) => (where.leftAt === null ? m.leftAt === null : true))
          .filter((m) => {
            if (where.room?.closedAt === null) {
              const room = rooms.get(m.roomId);
              return room ? room.closedAt === null : false;
            }
            return true;
          })
          .map((m) => ({ roomId: m.roomId }));
      },
    ),
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { roomId_guestId: { roomId: string; guestId: string } };
      }) => {
        const key = `${where.roomId_guestId.roomId}:${where.roomId_guestId.guestId}`;
        const existing = memberships.get(key);
        return existing ? { ...existing } : null;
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
        const key = `${where.roomId_guestId.roomId}:${where.roomId_guestId.guestId}`;
        const existing = memberships.get(key);
        if (!existing) {
          throw new Error(`Membership ${key} not found`);
        }
        if (data.leftAt !== undefined) existing.leftAt = data.leftAt;
        if (data.isReady !== undefined) existing.isReady = data.isReady;
        return { ...existing };
      },
    ),
    upsert: vi.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: { roomId_guestId: { roomId: string; guestId: string } };
        create: {
          roomId: string;
          guestId: string;
          isReady: boolean;
          joinedAt: Date;
          leftAt: Date | null;
        };
        update: {
          isReady: boolean;
          joinedAt: Date;
          leftAt: Date | null;
        };
      }) => {
        const key = `${where.roomId_guestId.roomId}:${where.roomId_guestId.guestId}`;
        const existing = memberships.get(key);
        if (existing) {
          existing.isReady = update.isReady;
          existing.joinedAt = update.joinedAt;
          existing.leftAt = update.leftAt;
          return { ...existing };
        }
        const created: StoredMembership = {
          id: `mem_${nextMembershipId++}`,
          roomId: create.roomId,
          guestId: create.guestId,
          isReady: create.isReady,
          joinedAt: create.joinedAt,
          leftAt: create.leftAt,
        };
        memberships.set(key, created);
        return { ...created };
      },
    ),
  };

  const reportDelegate = {
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: {
          reporterGuestId_messageId: {
            reporterGuestId: string;
            messageId: string;
          };
        };
      }) => {
        const key = `${where.reporterGuestId_messageId.reporterGuestId}:${where.reporterGuestId_messageId.messageId}`;
        const existing = reports.get(key);
        return existing ? { ...existing } : null;
      },
    ),
    create: vi.fn(
      async ({
        data,
      }: {
        data: {
          roomId: string;
          reporterGuestId: string;
          reportedGuestId: string;
          messageId: string;
          reason: string;
          reportedMessageText: string;
          contextJson: unknown;
          expiresAt: Date;
        };
      }) => {
        const key = `${data.reporterGuestId}:${data.messageId}`;
        if (reports.has(key)) {
          const err = new Error('Unique constraint failed') as Error & {
            code: string;
          };
          err.code = 'P2002';
          throw err;
        }
        const created: StoredReport = {
          id: `rep_${nextReportId++}`,
          roomId: data.roomId,
          reporterGuestId: data.reporterGuestId,
          reportedGuestId: data.reportedGuestId,
          messageId: data.messageId,
          reason: data.reason,
          reportedMessageText: data.reportedMessageText,
          contextJson: data.contextJson,
          expiresAt: data.expiresAt,
          createdAt: new Date(),
        };
        reports.set(key, created);
        return { ...created };
      },
    ),
  };

  const guestDelegate = {
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { id?: string; sessionTokenHash?: string };
      }) => {
        if (where.id) {
          const g = guests.get(where.id);
          return g ? { ...g } : null;
        }
        if (where.sessionTokenHash) {
          const g = Array.from(guests.values()).find(
            (item) => item.sessionTokenHash === where.sessionTokenHash,
          );
          return g ? { ...g } : null;
        }
        return null;
      },
    ),
    create: vi.fn(
      async ({
        data,
      }: {
        data: { username: string; avatar: string; sessionTokenHash: string };
      }) => {
        const now = new Date();
        const created: StoredGuest = {
          id: `guest_${nextGuestId++}`,
          username: data.username,
          avatar: data.avatar,
          sessionTokenHash: data.sessionTokenHash,
          createdAt: now,
          updatedAt: now,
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
        data: { lastSeenAt: Date };
      }) => {
        const existing = guests.get(where.id);
        if (!existing) {
          throw new Error(`Guest ${where.id} not found`);
        }
        existing.lastSeenAt = data.lastSeenAt;
        existing.updatedAt = new Date();
        return { ...existing };
      },
    ),
  };

  return {
    guest: guestDelegate,
    room: roomDelegate,
    roomMembership: roomMembershipDelegate,
    report: reportDelegate,
    $transaction: vi.fn(
      async <T>(
        fn: (tx: {
          room: typeof roomDelegate;
          roomMembership: typeof roomMembershipDelegate;
          $queryRaw: (
            strings: TemplateStringsArray,
            ...values: unknown[]
          ) => Promise<unknown[]>;
        }) => Promise<T>,
      ) => {
        let releaseLock: (() => void) | null = null;
        let lockedRoomId: string | null = null;

        const $queryRaw = async (
          _strings: TemplateStringsArray,
          ...values: unknown[]
        ) => {
          const roomId = String(values[0] ?? '');
          while (roomLocks.has(roomId)) {
            await roomLocks.get(roomId);
          }
          lockedRoomId = roomId;
          const lockPromise = new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
          roomLocks.set(roomId, lockPromise);
          return [{ id: roomId }];
        };

        try {
          return await fn({
            room: roomDelegate,
            roomMembership: roomMembershipDelegate,
            $queryRaw,
          });
        } finally {
          if (lockedRoomId && releaseLock) {
            roomLocks.delete(lockedRoomId);
            (releaseLock as () => void)();
          }
        }
      },
    ),
    _guests: guests,
    _rooms: rooms,
    _memberships: memberships,
    _reports: reports,
  };
}

function seedGuest(
  prisma: ReturnType<typeof createInMemoryPrisma>,
  id: string,
  username: string,
  avatar = 'brush',
): GuestIdentity {
  const now = new Date();
  prisma._guests.set(id, {
    id,
    username,
    avatar,
    sessionTokenHash: `hash_${id}`,
    createdAt: now,
    updatedAt: now,
    lastSeenAt: now,
  });
  return {
    guestId: id,
    username,
    avatar: avatar as GuestIdentity['avatar'],
  };
}

function seedRoomWithMembers(
  prisma: ReturnType<typeof createInMemoryPrisma>,
  options: {
    id: string;
    code: string;
    host: GuestIdentity;
    guest?: GuestIdentity;
    status?: string;
  },
): StoredRoom {
  const now = new Date();
  const room: StoredRoom = {
    id: options.id,
    code: options.code,
    hostId: options.host.guestId,
    status: options.status ?? 'LOBBY',
    joinOpen: true,
    difficulty: 'medium',
    rounds: 3,
    roundDurationSeconds: 60,
    lastActivityAt: now,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  prisma._rooms.set(room.id, room);
  prisma._memberships.set(`${room.id}:${options.host.guestId}`, {
    id: `mem_${room.id}_${options.host.guestId}`,
    roomId: room.id,
    guestId: options.host.guestId,
    isReady: false,
    joinedAt: now,
    leftAt: null,
  });
  if (options.guest) {
    prisma._memberships.set(`${room.id}:${options.guest.guestId}`, {
      id: `mem_${room.id}_${options.guest.guestId}`,
      roomId: room.id,
      guestId: options.guest.guestId,
      isReady: false,
      joinedAt: new Date(now.getTime() + 1_000),
      leftAt: null,
    });
  }
  return room;
}

describe('M1.8 reports service & validation', () => {
  let chatStore: LobbyChatStore;
  let joinStore: JoinRequestStore;
  let transferStore: HostTransferStore;

  beforeEach(() => {
    chatStore = new LobbyChatStore();
    joinStore = new JoinRequestStore();
    transferStore = new HostTransferStore();
  });

  afterEach(() => {
    chatStore.clearAll();
    joinStore.clearAll();
    transferStore.clearAll();
  });

  it('creates a private 30-day report with up to 3 before/after context messages and prevents duplicates & self-reports', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostOne');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const outsider = seedGuest(prisma, 'guest_3', 'Outsider');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABCD23',
      host,
      guest,
    });

    const msgIds: string[] = [];
    for (let i = 0; i < 9; i++) {
      const sender = i % 2 === 0 ? host : guest;
      const msg = chatStore.addMessage(
        room.id,
        sender,
        `msg_${i}`,
        10_000 + i * 4_000,
      );
      msgIds.push(msg.id);
    }

    // Target index 4 (host's message "msg_4"), so before = [1,2,3], after = [5,6,7]
    const targetMsgId = msgIds[4]!;
    const now = new Date('2026-12-03T12:00:00.000Z');

    const created = await createReport(
      guest,
      room.id,
      { messageId: targetMsgId, reason: 'spam' },
      {
        prisma: prisma as unknown as ReportsPrismaClient,
        lobbyChatStore: chatStore,
        now: () => now,
      },
    );

    expect(created.report.roomId).toBe(room.id);
    expect(created.report.messageId).toBe(targetMsgId);
    expect(created.report.reason).toBe('spam');
    const expectedExpiry = new Date(
      now.getTime() + REPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(created.report.expiresAt).toBe(expectedExpiry);

    const stored = prisma._reports.get(`${guest.guestId}:${targetMsgId}`);
    expect(stored?.reportedGuestId).toBe(host.guestId);
    expect(stored?.reportedMessageText).toBe('msg_4');
    const ctx = stored?.contextJson as {
      before: Array<{ text: string }>;
      reported: { text: string };
      after: Array<{ text: string }>;
    };
    expect(ctx.before.map((m) => m.text)).toEqual(['msg_1', 'msg_2', 'msg_3']);
    expect(ctx.reported.text).toBe('msg_4');
    expect(ctx.after.map((m) => m.text)).toEqual(['msg_5', 'msg_6', 'msg_7']);

    // Duplicate report against the same message fails with 409
    await expect(
      createReport(
        guest,
        room.id,
        { messageId: targetMsgId, reason: 'harassment' },
        {
          prisma: prisma as unknown as ReportsPrismaClient,
          lobbyChatStore: chatStore,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // No artificial report cooldown: reporting another distinct message succeeds immediately
    const secondReport = await createReport(
      guest,
      room.id,
      { messageId: msgIds[6]!, reason: 'other' },
      {
        prisma: prisma as unknown as ReportsPrismaClient,
        lobbyChatStore: chatStore,
      },
    );
    expect(secondReport.report.messageId).toBe(msgIds[6]);

    // Self-report rejected with 400
    await expect(
      createReport(
        host,
        room.id,
        { messageId: targetMsgId, reason: 'spam' },
        {
          prisma: prisma as unknown as ReportsPrismaClient,
          lobbyChatStore: chatStore,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 400 });

    // Non-member rejected with 403
    await expect(
      createReport(
        outsider,
        room.id,
        { messageId: targetMsgId, reason: 'spam' },
        {
          prisma: prisma as unknown as ReportsPrismaClient,
          lobbyChatStore: chatStore,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Invalid reason rejected with ZodError
    await expect(
      createReport(
        guest,
        room.id,
        {
          messageId: targetMsgId,
          reason: 'invalid_reason' as unknown as 'spam',
        },
        {
          prisma: prisma as unknown as ReportsPrismaClient,
          lobbyChatStore: chatStore,
        },
      ),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('handles concurrent duplicate reports cleanly and allows reporting after reported player leaves or post-match', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostOne');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABCD23',
      host,
      guest,
    });

    const msg = chatStore.addMessage(room.id, guest, 'Bad message', 10_000);
    const secondMsg = chatStore.addMessage(
      room.id,
      guest,
      'Another message',
      20_000,
    );

    // Simulate concurrent duplicate submissions
    const results = await Promise.allSettled([
      createReport(
        host,
        room.id,
        { messageId: msg.id, reason: 'inappropriate_content' },
        {
          prisma: prisma as unknown as ReportsPrismaClient,
          lobbyChatStore: chatStore,
        },
      ),
      createReport(
        host,
        room.id,
        { messageId: msg.id, reason: 'inappropriate_content' },
        {
          prisma: prisma as unknown as ReportsPrismaClient,
          lobbyChatStore: chatStore,
        },
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 409,
    });

    // Reported player leaves -> active host can still report their earlier message
    await leaveRoom(guest, room.id, {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
      lobbyChatStore: chatStore,
    });

    room.status = 'MATCH_COMPLETED';
    const postLeaveReport = await createReport(
      host,
      room.id,
      { messageId: secondMsg.id, reason: 'harassment' },
      {
        prisma: prisma as unknown as ReportsPrismaClient,
        lobbyChatStore: chatStore,
      },
    );
    expect(postLeaveReport.report.messageId).toBe(secondMsg.id);

    // Departed guest cannot report
    await expect(
      createReport(
        guest,
        room.id,
        { messageId: msg.id, reason: 'spam' },
        {
          prisma: prisma as unknown as ReportsPrismaClient,
          lobbyChatStore: chatStore,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('M1.8 lobby edge cases', () => {
  let chatStore: LobbyChatStore;
  let joinStore: JoinRequestStore;
  let transferStore: HostTransferStore;

  beforeEach(() => {
    chatStore = new LobbyChatStore();
    joinStore = new JoinRequestStore();
    transferStore = new HostTransferStore();
  });

  afterEach(() => {
    chatStore.clearAll();
    joinStore.clearAll();
    transferStore.clearAll();
  });

  it('invalidates old code on regeneration, rejects expired-inactivity rooms, and resets readiness/chat on departures', async () => {
    const prisma = createInMemoryPrisma();
    const host = seedGuest(prisma, 'guest_1', 'HostOne');
    const guest = seedGuest(prisma, 'guest_2', 'PlayerTwo');
    const joiner = seedGuest(prisma, 'guest_3', 'JoinerThree');
    const room = seedRoomWithMembers(prisma, {
      id: 'room_1',
      code: 'ABCD23',
      host,
    });

    const deps = {
      prisma: prisma as unknown as RoomsPrismaClient,
      joinRequestStore: joinStore,
      hostTransferStore: transferStore,
      lobbyChatStore: chatStore,
    };

    // Pending join request using initial code is cancelled on regeneration, and old code is 404
    const pendingJoin = await requestJoinRoom(joiner, 'ABCD23', deps);
    expect(pendingJoin.status).toBe('PENDING');

    const regenerated = await regenerateRoomCode(host, room.id, {
      ...deps,
      generateCode: () => 'WXYZ89',
    });
    expect(regenerated.code).toBe('WXYZ89');

    await expect(requestJoinRoom(joiner, 'ABCD23', deps)).rejects.toMatchObject(
      { statusCode: 404 },
    );

    // Inactive lobby (> 15 min) rejects join attempts with 409
    room.lastActivityAt = new Date(
      Date.now() - LOBBY_INACTIVITY_TTL_MS - 1_000,
    );
    await expect(requestJoinRoom(joiner, 'WXYZ89', deps)).rejects.toMatchObject(
      { statusCode: 409 },
    );

    // Reset activity, add guest, ready up both, send chat, then kick guest -> readiness resets
    room.lastActivityAt = new Date();
    prisma._memberships.set(`${room.id}:${guest.guestId}`, {
      id: `mem_${room.id}_${guest.guestId}`,
      roomId: room.id,
      guestId: guest.guestId,
      isReady: false,
      joinedAt: new Date(),
      leftAt: null,
    });

    await setPlayerReady(host, room.id, true, deps);
    await setPlayerReady(guest, room.id, true, deps);
    await sendLobbyChatMessage(guest, room.id, 'Before kick', deps);

    const kickRes = await kickPlayer(host, room.id, guest.guestId, deps);
    expect(kickRes.room.players).toHaveLength(1);
    expect(kickRes.room.players[0]?.isReady).toBe(false);

    // Remaining host leaves -> room closes & ephemeral chat is cleared
    const leaveRes = await leaveRoom(host, room.id, deps);
    expect(leaveRes.closed).toBe(true);
    expect(chatStore.getMessages(room.id)).toEqual([]);
  });
});

describe('M1.8 HTTP report endpoint integration', () => {
  const openServers: HttpServer[] = [];
  const openSocketServers: TypedSocketServer[] = [];
  const lifecycleManagers: RoomLifecycleManager[] = [];

  afterEach(async () => {
    for (const lm of lifecycleManagers.splice(0)) {
      lm.clearAll();
    }
    for (const io of openSocketServers.splice(0)) {
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
    for (const srv of openServers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  async function startServer() {
    const prisma = createInMemoryPrisma();
    const joinRequestStore = new JoinRequestStore();
    const hostTransferStore = new HostTransferStore();
    const lobbyChatStore = new LobbyChatStore();
    const lifecycleManager = new RoomLifecycleManager();
    lifecycleManagers.push(lifecycleManager);

    let ioRef: TypedSocketServer | null = null;
    const app = createApp({
      isProduction: false,
      prisma: prisma as unknown as GuestPrismaClient &
        Partial<RoomsPrismaClient> &
        Partial<ReportsPrismaClient>,
      joinRequestStore,
      hostTransferStore,
      lobbyChatStore,
      lifecycleManager,
      getSocketServer: () => ioRef ?? undefined,
    });
    const httpServer = createServer(app);
    ioRef = createSocketServer(httpServer, {
      prisma: prisma as unknown as GuestPrismaClient,
      joinRequestStore,
      hostTransferStore,
      lobbyChatStore,
      lifecycleManager,
    });

    openServers.push(httpServer);
    openSocketServers.push(ioRef);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${addr.port}`, prisma };
  }

  async function createGuestSession(baseUrl: string, username: string) {
    const res = await fetch(`${baseUrl}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, avatar: 'brush' }),
    });
    expect(res.status).toBe(201);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const { guest } = (await res.json()) as { guest: GuestIdentity };
    return { cookie, guest };
  }

  it('requires auth, validates payload, creates private report via HTTP, and rejects duplicates with 409', async () => {
    const { baseUrl } = await startServer();

    const unauthRes = await fetch(`${baseUrl}/api/rooms/room_1/reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: 'm1', reason: 'spam' }),
    });
    expect(unauthRes.status).toBe(401);

    const host = await createGuestSession(baseUrl, 'ReportHost');
    const guest = await createGuestSession(baseUrl, 'ReportGuest');

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: host.cookie },
      body: JSON.stringify({}),
    });
    const createdRoom = roomResponseSchema.parse(await createRes.json()).room;

    const joinRes = await fetch(`${baseUrl}/api/rooms/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: guest.cookie },
      body: JSON.stringify({ code: createdRoom.code }),
    });
    const { joinRequest } = (await joinRes.json()) as {
      joinRequest: { requestId: string };
    };
    await fetch(
      `${baseUrl}/api/rooms/${createdRoom.id}/join-requests/${joinRequest.requestId}/approve`,
      { method: 'POST', headers: { cookie: host.cookie } },
    );

    const chatRes = await fetch(`${baseUrl}/api/rooms/${createdRoom.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: host.cookie },
      body: JSON.stringify({ text: 'Offending message' }),
    });
    expect(chatRes.status).toBe(201);
    const { message } = (await chatRes.json()) as {
      message: { id: string };
    };

    const reportRes = await fetch(
      `${baseUrl}/api/rooms/${createdRoom.id}/reports`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: guest.cookie },
        body: JSON.stringify({
          messageId: message.id,
          reason: 'harassment',
          reporterGuestId: host.guest.guestId,
        }),
      },
    );
    expect(reportRes.status).toBe(201);
    const parsedReport = createReportResponseSchema.parse(
      await reportRes.json(),
    );
    expect(parsedReport.report.messageId).toBe(message.id);
    expect(parsedReport.report.reason).toBe('harassment');

    const dupRes = await fetch(
      `${baseUrl}/api/rooms/${createdRoom.id}/reports`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: guest.cookie },
        body: JSON.stringify({ messageId: message.id, reason: 'spam' }),
      },
    );
    expect(dupRes.status).toBe(409);
  });
});
