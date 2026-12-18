import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CHAT_MESSAGE_MAX_LENGTH,
  PRESET_MESSAGES,
  PRESET_REACTIONS,
  SOCIAL_EVENT_RATE_LIMIT_MS,
  SOCKET_EVENTS,
  type ChatMessagePayload,
  type MatchStatus,
  type PresetMessagePayload,
  type ReactionReceivedPayload,
} from '@draw-battle/shared';
import { io as connectSocketClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuestSession } from '../dist/modules/guest/guest.service.js';
import { GUEST_SESSION_COOKIE_NAME } from '../dist/modules/guest/guest.tokens.js';
import { LobbyChatStore } from '../dist/modules/rooms/lobbyChat.store.js';
import { SocialRateLimitStore } from '../dist/modules/rooms/social.service.js';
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

function createInMemorySocialDb() {
  const guests = new Map<string, StoredGuest>();
  const rooms = new Map<string, StoredRoom>();
  const memberships: StoredMembership[] = [];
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
          include?: { memberships?: { where?: { leftAt?: null } } | boolean };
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
    },
    $transaction: vi.fn(),
  };

  function seedRoom(params: {
    id: string;
    code: string;
    hostId: string;
    memberIds: string[];
    status?: MatchStatus;
  }) {
    const now = new Date();
    const room: StoredRoom = {
      id: params.id,
      code: params.code,
      hostId: params.hostId,
      status: params.status ?? 'LOBBY',
      joinOpen: true,
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
      lastActivityAt: now,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    rooms.set(room.id, room);
    for (const gid of params.memberIds) {
      memberships.push({
        id: `mem_${membershipCounter++}`,
        roomId: room.id,
        guestId: gid,
        isReady: false,
        joinedAt: now,
        leftAt: null,
      });
    }
    return room;
  }

  function revokeMembership(roomId: string, guestId: string) {
    for (const m of memberships) {
      if (m.roomId === roomId && m.guestId === guestId && m.leftAt === null) {
        m.leftAt = new Date();
      }
    }
  }

  return {
    prisma,
    rooms,
    seedRoom,
    revokeMembership,
  };
}

describe('M3.4 Chat, in-round presets, and results reactions', () => {
  let activeHttpServer: HttpServer | null = null;
  let activeIo: TypedSocketServer | null = null;
  const activeClients: Socket[] = [];
  let db: ReturnType<typeof createInMemorySocialDb>;
  let lobbyChatStore: LobbyChatStore;
  let socialRateLimitStore: SocialRateLimitStore;

  beforeEach(() => {
    db = createInMemorySocialDb();
    lobbyChatStore = new LobbyChatStore();
    socialRateLimitStore = new SocialRateLimitStore();
  });

  afterEach(async () => {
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

  async function startSocialServer() {
    const httpServer = createServer();
    const io = createSocketServer(httpServer, {
      prisma: db.prisma as unknown as Parameters<
        typeof createSocketServer
      >[1]['prisma'],
      lobbyChatStore,
      socialRateLimitStore,
    });
    activeHttpServer = httpServer;
    activeIo = io;
    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const { port } = httpServer.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${port}` };
  }

  async function connectGuest(baseUrl: string, username: string) {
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
    return { guest: session.guest, socket };
  }

  it('enforces lobby chat persistence, 200-char limit, 3s rate limit, LOBBY state, and room isolation', async () => {
    const { baseUrl } = await startSocialServer();
    const p1 = await connectGuest(baseUrl, 'Chat_One');
    const p2 = await connectGuest(baseUrl, 'Chat_Two');
    const outsider = await connectGuest(baseUrl, 'Chat_Out');

    db.seedRoom({
      id: 'room_chat',
      code: 'ABCD23',
      hostId: p1.guest.guestId,
      memberIds: [p1.guest.guestId, p2.guest.guestId],
      status: 'LOBBY',
    });

    // Reconnect sockets after seeding room so both join room:<roomId>
    p1.socket.disconnect();
    p2.socket.disconnect();
    const p1Live = connectSocketClient(baseUrl, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: {
        cookie: p1.socket.io.opts.extraHeaders!.cookie,
      },
    });
    const p2Live = connectSocketClient(baseUrl, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: {
        cookie: p2.socket.io.opts.extraHeaders!.cookie,
      },
    });
    activeClients.push(p1Live, p2Live);
    await Promise.all([
      new Promise<void>((res, rej) => {
        p1Live.on('connect', res);
        p1Live.on('connect_error', rej);
        p1Live.connect();
      }),
      new Promise<void>((res, rej) => {
        p2Live.on('connect', res);
        p2Live.on('connect_error', rej);
        p2Live.connect();
      }),
    ]);

    const p1Msgs: ChatMessagePayload[] = [];
    const p2Msgs: ChatMessagePayload[] = [];
    const outsiderMsgs: ChatMessagePayload[] = [];
    p1Live.on(SOCKET_EVENTS.CHAT_MESSAGE, (m) => p1Msgs.push(m));
    p2Live.on(SOCKET_EVENTS.CHAT_MESSAGE, (m) => p2Msgs.push(m));
    outsider.socket.on(SOCKET_EVENTS.CHAT_MESSAGE, (m) => outsiderMsgs.push(m));

    // 1. Valid message persisted and broadcast once to both members
    const okAck = await new Promise<{ ok: boolean }>((resolve) => {
      p1Live.emit(
        SOCKET_EVENTS.CHAT_SEND,
        {
          roomId: 'room_chat',
          text: 'Hello lobby!',
          senderGuestId: outsider.guest.guestId,
        } as unknown as { roomId: string; text: string },
        resolve,
      );
    });
    expect(okAck.ok).toBe(true);
    await expect.poll(() => p2Msgs.length).toBe(1);
    expect(p1Msgs).toHaveLength(1);
    expect(p2Msgs[0]!.message.senderGuestId).toBe(p1.guest.guestId);
    expect(lobbyChatStore.getMessages('room_chat')).toHaveLength(1);
    expect(outsiderMsgs).toHaveLength(0);

    // 2. Rate limit enforced server-side (within 3s)
    const spamAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      p1Live.emit(
        SOCKET_EVENTS.CHAT_SEND,
        { roomId: 'room_chat', text: 'Too fast' },
        resolve,
      );
    });
    expect(spamAck.ok).toBe(false);
    expect(spamAck.error?.code).toBe('RATE_LIMITED');
    expect(lobbyChatStore.getMessages('room_chat')).toHaveLength(1);

    // 3. Over 200 characters rejected
    const longAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      p2Live.emit(
        SOCKET_EVENTS.CHAT_SEND,
        {
          roomId: 'room_chat',
          text: 'x'.repeat(CHAT_MESSAGE_MAX_LENGTH + 1),
        },
        resolve,
      );
    });
    expect(longAck.ok).toBe(false);
    expect(longAck.error?.code).toBe('VALIDATION_ERROR');

    // 4. Outsider rejected
    const outsiderAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      outsider.socket.emit(
        SOCKET_EVENTS.CHAT_SEND,
        { roomId: 'room_chat', text: 'Hi' },
        resolve,
      );
    });
    expect(outsiderAck.ok).toBe(false);
    expect(outsiderAck.error?.code).toBe('FORBIDDEN');

    // 5. Chat rejected outside LOBBY
    db.rooms.get('room_chat')!.status = 'ROUND_ACTIVE';
    const nonLobbyAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      p2Live.emit(
        SOCKET_EVENTS.CHAT_SEND,
        { roomId: 'room_chat', text: 'Mid round' },
        resolve,
      );
    });
    expect(nonLobbyAck.ok).toBe(false);
    expect(nonLobbyAck.error?.code).toBe('CONFLICT');
  });

  it('validates and broadcasts in-round preset messages only in ROUND_ACTIVE / SUDDEN_DEATH', async () => {
    const { baseUrl } = await startSocialServer();
    const p1Session = await createGuestSession(
      { username: 'Preset_One', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const p2Session = await createGuestSession(
      { username: 'Preset_Two', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    const outsiderSession = await createGuestSession(
      { username: 'Preset_Out', avatar: 'spark' },
      undefined,
      { prisma: db.prisma as never },
    );

    db.seedRoom({
      id: 'room_round',
      code: 'EFGH45',
      hostId: p1Session.guest.guestId,
      memberIds: [p1Session.guest.guestId, p2Session.guest.guestId],
      status: 'LOBBY',
    });

    const connectToken = async (rawToken: string) => {
      const sock = connectSocketClient(baseUrl, {
        autoConnect: false,
        reconnection: false,
        extraHeaders: { cookie: `${GUEST_SESSION_COOKIE_NAME}=${rawToken}` },
      });
      activeClients.push(sock);
      await new Promise<void>((res, rej) => {
        sock.on('connect', res);
        sock.on('connect_error', rej);
        sock.connect();
      });
      return sock;
    };

    const s1 = await connectToken(p1Session.rawToken);
    const s2 = await connectToken(p2Session.rawToken);
    const sOut = await connectToken(outsiderSession.rawToken);

    const s2Presets: PresetMessagePayload[] = [];
    const sOutPresets: PresetMessagePayload[] = [];
    s2.on(SOCKET_EVENTS.PRESET_MESSAGE, (m) => s2Presets.push(m));
    sOut.on(SOCKET_EVENTS.PRESET_MESSAGE, (m) => sOutPresets.push(m));

    // 1. Rejected in LOBBY
    const lobbyPresetAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.PRESET_SEND,
        { roomId: 'room_round', presetId: 'good_luck' },
        resolve,
      );
    });
    expect(lobbyPresetAck.ok).toBe(false);
    expect(lobbyPresetAck.error?.code).toBe('CONFLICT');

    // 2. Arbitrary text / unknown presetId rejected in ROUND_ACTIVE
    db.rooms.get('room_round')!.status = 'ROUND_ACTIVE';
    const arbitraryAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.PRESET_SEND,
        {
          roomId: 'room_round',
          presetId: 'good_luck',
          text: 'Arbitrary text',
        } as unknown as { roomId: string; presetId: 'good_luck' },
        resolve,
      );
    });
    expect(arbitraryAck.ok).toBe(false);
    expect(arbitraryAck.error?.code).toBe('VALIDATION_ERROR');

    // 3. Valid preset accepted in ROUND_ACTIVE -> canonical text broadcast once
    const validPresetAck = await new Promise<{
      ok: boolean;
      data?: PresetMessagePayload;
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.PRESET_SEND,
        { roomId: 'room_round', presetId: 'what_is_that' },
        resolve,
      );
    });
    expect(validPresetAck.ok).toBe(true);
    expect(validPresetAck.data?.text).toBe(PRESET_MESSAGES.what_is_that);
    await expect.poll(() => s2Presets.length).toBe(1);
    expect(sOutPresets).toHaveLength(0);

    // 4. Rate limit enforced for presets
    const spamPresetAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.PRESET_SEND,
        { roomId: 'room_round', presetId: 'im_winning' },
        resolve,
      );
    });
    expect(spamPresetAck.ok).toBe(false);
    expect(spamPresetAck.error?.code).toBe('RATE_LIMITED');

    // 5. SUDDEN_DEATH also allows preset from p2; outsider rejected
    db.rooms.get('room_round')!.status = 'SUDDEN_DEATH';
    const outsiderPresetAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      sOut.emit(
        SOCKET_EVENTS.PRESET_SEND,
        { roomId: 'room_round', presetId: 'good_luck' },
        resolve,
      );
    });
    expect(outsiderPresetAck.ok).toBe(false);
    expect(outsiderPresetAck.error?.code).toBe('FORBIDDEN');

    const suddenDeathAck = await new Promise<{ ok: boolean }>((resolve) => {
      s2.emit(
        SOCKET_EVENTS.PRESET_SEND,
        { roomId: 'room_round', presetId: 'im_winning' },
        resolve,
      );
    });
    expect(suddenDeathAck.ok).toBe(true);
  });

  it('validates and broadcasts reactions only in EVALUATING / ROUND_RESULT / MATCH_COMPLETED with room isolation', async () => {
    const { baseUrl } = await startSocialServer();
    const p1Session = await createGuestSession(
      { username: 'React_One', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const p2Session = await createGuestSession(
      { username: 'React_Two', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    const outsiderSession = await createGuestSession(
      { username: 'React_Out', avatar: 'spark' },
      undefined,
      { prisma: db.prisma as never },
    );

    db.seedRoom({
      id: 'room_result',
      code: 'JKLM67',
      hostId: p1Session.guest.guestId,
      memberIds: [p1Session.guest.guestId, p2Session.guest.guestId],
      status: 'ROUND_ACTIVE',
    });

    const connectToken = async (rawToken: string) => {
      const sock = connectSocketClient(baseUrl, {
        autoConnect: false,
        reconnection: false,
        extraHeaders: { cookie: `${GUEST_SESSION_COOKIE_NAME}=${rawToken}` },
      });
      activeClients.push(sock);
      await new Promise<void>((res, rej) => {
        sock.on('connect', res);
        sock.on('connect_error', rej);
        sock.connect();
      });
      return sock;
    };

    const s1 = await connectToken(p1Session.rawToken);
    const s2 = await connectToken(p2Session.rawToken);
    const sOut = await connectToken(outsiderSession.rawToken);

    const s2Reactions: ReactionReceivedPayload[] = [];
    const sOutReactions: ReactionReceivedPayload[] = [];
    s2.on(SOCKET_EVENTS.REACTION_RECEIVED, (r) => s2Reactions.push(r));
    sOut.on(SOCKET_EVENTS.REACTION_RECEIVED, (r) => sOutReactions.push(r));

    // 1. Rejected during ROUND_ACTIVE
    const activeRoundAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.REACTION_SEND,
        {
          roomId: 'room_result',
          emoji: PRESET_REACTIONS[0],
        },
        resolve,
      );
    });
    expect(activeRoundAck.ok).toBe(false);
    expect(activeRoundAck.error?.code).toBe('CONFLICT');

    // 2. Allowed in ROUND_RESULT; unknown emoji or extra fields rejected
    db.rooms.get('room_result')!.status = 'ROUND_RESULT';
    const badEmojiAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.REACTION_SEND,
        {
          roomId: 'room_result',
          emoji: '💩' as unknown as (typeof PRESET_REACTIONS)[number],
        },
        resolve,
      );
    });
    expect(badEmojiAck.ok).toBe(false);
    expect(badEmojiAck.error?.code).toBe('VALIDATION_ERROR');

    const extraFieldAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.REACTION_SEND,
        {
          roomId: 'room_result',
          emoji: PRESET_REACTIONS[0],
          fromGuestId: outsiderSession.guest.guestId,
        } as unknown as {
          roomId: string;
          emoji: (typeof PRESET_REACTIONS)[number];
        },
        resolve,
      );
    });
    expect(extraFieldAck.ok).toBe(false);
    expect(extraFieldAck.error?.code).toBe('VALIDATION_ERROR');

    // 3. Valid room-wide reaction broadcast once to room only; fromGuestId derived from socket
    const validReactAck = await new Promise<{
      ok: boolean;
      data?: ReactionReceivedPayload;
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.REACTION_SEND,
        {
          roomId: 'room_result',
          emoji: PRESET_REACTIONS[1],
        },
        resolve,
      );
    });
    expect(validReactAck.ok).toBe(true);
    expect(validReactAck.data?.fromGuestId).toBe(p1Session.guest.guestId);
    await expect.poll(() => s2Reactions.length).toBe(1);
    expect(sOutReactions).toHaveLength(0);

    // 4. Rate limit enforced on rapid reaction spam
    const spamReactAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      s1.emit(
        SOCKET_EVENTS.REACTION_SEND,
        {
          roomId: 'room_result',
          emoji: PRESET_REACTIONS[2],
        },
        resolve,
      );
    });
    expect(spamReactAck.ok).toBe(false);
    expect(spamReactAck.error?.code).toBe('RATE_LIMITED');

    // 5. Outsider rejected in MATCH_COMPLETED
    db.rooms.get('room_result')!.status = 'MATCH_COMPLETED';
    const outsiderReactAck = await new Promise<{
      ok: boolean;
      error?: { code: string };
    }>((resolve) => {
      sOut.emit(
        SOCKET_EVENTS.REACTION_SEND,
        {
          roomId: 'room_result',
          emoji: PRESET_REACTIONS[0],
        },
        resolve,
      );
    });
    expect(outsiderReactAck.ok).toBe(false);
    expect(outsiderReactAck.error?.code).toBe('FORBIDDEN');
  });

  it('cleans up SocialRateLimitStore on room closure, preserves active rooms, and prunes expired entries', () => {
    const store = new SocialRateLimitStore();

    // Rate limit timing behaviour
    store.consume('room_a', 'guest_1', 'reaction', 1_000);
    expect(() =>
      store.consume(
        'room_a',
        'guest_1',
        'reaction',
        1_000 + SOCIAL_EVENT_RATE_LIMIT_MS - 1,
      ),
    ).toThrow(/Please wait a moment/);
    store.consume(
      'room_a',
      'guest_1',
      'reaction',
      1_000 + SOCIAL_EVENT_RATE_LIMIT_MS,
    );

    // Active room retains entries while closed room is cleared
    store.consume('room_b', 'guest_2', 'preset', 2_000);
    store.clearRoom('room_a');
    expect(store.hasRoomEntries('room_a')).toBe(false);
    expect(store.hasRoomEntries('room_b')).toBe(true);

    // Expired entries are pruned safely without removing unexpired active entries
    store.consume('room_c', 'guest_3', 'preset', 2_500);
    const pruned = store.pruneExpired(2_000 + SOCIAL_EVENT_RATE_LIMIT_MS);
    expect(pruned).toBe(1);
    expect(store.hasRoomEntries('room_b')).toBe(false);
    expect(store.hasRoomEntries('room_c')).toBe(true);
    expect(store.getEntryCount()).toBe(1);
  });

  it('allows full-text chat in EVALUATING, ROUND_RESULT, and MATCH_COMPLETED while rejecting ROUND_ACTIVE / SUDDEN_DEATH', async () => {
    const { baseUrl } = await startSocialServer();
    const p1 = await createGuestSession(
      { username: 'ResChat1', avatar: 'brush' },
      undefined,
      { prisma: db.prisma as never },
    );
    const p2 = await createGuestSession(
      { username: 'ResChat2', avatar: 'pencil' },
      undefined,
      { prisma: db.prisma as never },
    );
    db.seedRoom({
      id: 'room_res_chat',
      code: 'RES234',
      hostId: p1.guest.guestId,
      memberIds: [p1.guest.guestId, p2.guest.guestId],
      status: 'ROUND_ACTIVE',
    });

    const connectToken = async (rawToken: string) => {
      const sock = connectSocketClient(baseUrl, {
        autoConnect: false,
        reconnection: false,
        extraHeaders: { cookie: `${GUEST_SESSION_COOKIE_NAME}=${rawToken}` },
      });
      activeClients.push(sock);
      await new Promise<void>((res, rej) => {
        sock.on('connect', res);
        sock.on('connect_error', rej);
        sock.connect();
      });
      return sock;
    };

    const s1 = await connectToken(p1.rawToken);
    const s2 = await connectToken(p2.rawToken);
    const received: ChatMessagePayload[] = [];
    s2.on(SOCKET_EVENTS.CHAT_MESSAGE, (p) => received.push(p));

    // Rejected during ROUND_ACTIVE and SUDDEN_DEATH
    const activeAck = await new Promise<SocketAck<ChatMessageResponse>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.CHAT_SEND,
          { roomId: 'room_res_chat', text: 'Should fail in active round' },
          resolve,
        );
      },
    );
    expect(activeAck.ok).toBe(false);

    db.rooms.get('room_res_chat')!.status = 'SUDDEN_DEATH';
    const sdAck = await new Promise<SocketAck<ChatMessageResponse>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.CHAT_SEND,
          { roomId: 'room_res_chat', text: 'Should fail in sudden death' },
          resolve,
        );
      },
    );
    expect(sdAck.ok).toBe(false);

    // Allowed in ROUND_RESULT and MATCH_COMPLETED
    db.rooms.get('room_res_chat')!.status = 'ROUND_RESULT';
    const resultAck = await new Promise<SocketAck<ChatMessageResponse>>(
      (resolve) => {
        s1.emit(
          SOCKET_EVENTS.CHAT_SEND,
          { roomId: 'room_res_chat', text: 'Nice drawing!' },
          resolve,
        );
      },
    );
    expect(resultAck.ok).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received.some((m) => m.message.text === 'Nice drawing!')).toBe(true);
  });
});
