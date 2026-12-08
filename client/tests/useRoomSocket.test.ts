import { SOCKET_EVENTS, type RoomState } from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  applyPlayerUpdatedToRoom,
  bindRoomSocket,
  type TypedClientSocket,
} from '../src/features/room/useRoomSocket.js';

type Listener = (...args: unknown[]) => void;

function createMockSocket() {
  const listeners = new Map<string, Set<Listener>>();
  const connect = vi.fn();
  const disconnect = vi.fn();

  const socket = {
    io: {
      reconnection: vi.fn(),
      opts: {
        reconnection: true,
      },
    },
    on: vi.fn((event: string, fn: Listener) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
      return socket;
    }),
    off: vi.fn((event: string, fn: Listener) => {
      listeners.get(event)?.delete(fn);
      return socket;
    }),
    connect,
    disconnect,
    emitLocal(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };

  return socket;
}

const sampleRoom: RoomState = {
  id: 'room_1',
  code: 'ABCD23',
  status: 'LOBBY',
  settings: {
    difficulty: 'medium',
    rounds: 3,
    roundDurationSeconds: 60,
  },
  players: [
    {
      guestId: 'guest_1',
      username: 'Host_1',
      avatar: 'brush',
      isHost: true,
      isReady: false,
      connectionStatus: 'connected',
      score: 0,
    },
  ],
  hostId: 'guest_1',
  joinOpen: true,
  createdAt: '2026-12-03T00:00:00.000Z',
};

describe('bindRoomSocket', () => {
  it('subscribes to room events, syncs on reconnect without duplicate sockets, and cleans up all listeners', async () => {
    const socket = createMockSocket();
    const loadCurrentRoom = vi.fn().mockResolvedValue(sampleRoom);

    const onConnectionState = vi.fn();
    const onSocketError = vi.fn();
    const onRoomChange = vi.fn();
    const onJoinRequested = vi.fn();
    const onJoinApproved = vi.fn();
    const onJoinRejected = vi.fn();
    const onJoinExpired = vi.fn();
    const onHostTransferRequested = vi.fn();
    const onHostTransferAccepted = vi.fn();
    const onHostTransferNotice = vi.fn();
    const onRoomClosed = vi.fn();
    const onRoomKicked = vi.fn();
    const onPlayerUpdated = vi.fn();
    const onGameCountdown = vi.fn();
    const onGameStarted = vi.fn();
    const onChatMessage = vi.fn();
    const onPresetMessage = vi.fn();
    const onReactionReceived = vi.fn();
    const onReconnectRoomSynced = vi.fn();

    const cleanup = bindRoomSocket(socket as unknown as TypedClientSocket, {
      onConnectionState,
      onSocketError,
      onRoomChange,
      onJoinRequested,
      onJoinApproved,
      onJoinRejected,
      onJoinExpired,
      onHostTransferRequested,
      onHostTransferAccepted,
      onHostTransferNotice,
      onRoomClosed,
      onRoomKicked,
      onPlayerUpdated,
      onGameCountdown,
      onGameStarted,
      onChatMessage,
      onPresetMessage,
      onReactionReceived,
      onReconnectRoomSynced,
      loadCurrentRoom,
    });

    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect(onConnectionState).toHaveBeenCalledWith('connecting');
    expect(socket.listenerCount(SOCKET_EVENTS.ROOM_UPDATED)).toBe(1);

    // Initial connect does not trigger reconnect fetch
    socket.emitLocal('connect');
    expect(onConnectionState).toHaveBeenCalledWith('connected');
    expect(loadCurrentRoom).not.toHaveBeenCalled();

    // Disconnect then reconnect triggers loadCurrentRoom() sync
    socket.emitLocal('disconnect');
    expect(onConnectionState).toHaveBeenCalledWith('disconnected');
    socket.emitLocal('connect');
    await Promise.resolve();
    expect(loadCurrentRoom).toHaveBeenCalledTimes(1);
    expect(onRoomChange).toHaveBeenCalledWith(sampleRoom);
    expect(onReconnectRoomSynced).toHaveBeenCalledWith(sampleRoom.id);

    // Valid room:updated and transient join/transfer/kick/closed events
    socket.emitLocal(SOCKET_EVENTS.ROOM_UPDATED, { room: sampleRoom });
    socket.emitLocal(SOCKET_EVENTS.ROOM_JOIN_REQUESTED, {
      joinRequest: {
        requestId: 'req_1',
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester: {
          guestId: 'guest_2',
          username: 'Guest_2',
          avatar: 'pencil',
        },
        status: 'PENDING',
        createdAt: '2026-12-03T00:00:00.000Z',
        expiresAt: '2026-12-03T00:00:30.000Z',
      },
    });
    expect(onJoinRequested).toHaveBeenCalledTimes(1);

    socket.emitLocal(SOCKET_EVENTS.ROOM_KICKED, { roomId: 'room_1' });
    expect(onRoomKicked).toHaveBeenCalledWith({
      type: 'kicked',
      roomId: 'room_1',
    });

    socket.emitLocal(SOCKET_EVENTS.ROOM_CLOSED, {
      roomId: 'room_1',
      reason: 'inactive',
    });
    expect(onRoomClosed).toHaveBeenCalledWith({
      type: 'room_closed',
      roomId: 'room_1',
      reason: 'inactive',
    });

    // Valid chat:message delivers message; malformed chat:message is ignored
    const validChatMsg = {
      id: 'msg_1',
      roomId: 'room_1',
      senderGuestId: 'guest_1',
      senderUsername: 'Host_1',
      senderAvatar: 'brush',
      text: 'Ready up!',
      createdAt: '2026-12-03T00:00:00.000Z',
    };
    socket.emitLocal(SOCKET_EVENTS.CHAT_MESSAGE, { message: validChatMsg });
    socket.emitLocal(SOCKET_EVENTS.CHAT_MESSAGE, { message: { bad: true } });
    expect(onChatMessage).toHaveBeenCalledTimes(1);
    expect(onChatMessage).toHaveBeenCalledWith(validChatMsg);

    // Malformed payloads are ignored safely
    socket.emitLocal(SOCKET_EVENTS.ROOM_UPDATED, { room: { bad: true } });
    expect(onRoomChange).toHaveBeenCalledTimes(2);

    // Valid player:updated delivers player; malformed is ignored
    const updatedPlayer = {
      ...sampleRoom.players[0]!,
      isReady: true,
    };
    socket.emitLocal(SOCKET_EVENTS.PLAYER_UPDATED, { player: updatedPlayer });
    socket.emitLocal(SOCKET_EVENTS.PLAYER_UPDATED, { player: { bad: true } });
    expect(onPlayerUpdated).toHaveBeenCalledTimes(1);
    expect(onPlayerUpdated).toHaveBeenCalledWith(updatedPlayer);

    const validCountdown = {
      roomId: 'room_1',
      matchId: 'match_1',
      secondsRemaining: 5,
      endsAt: '2026-12-03T00:00:05.000Z',
      cancelled: false,
    };
    socket.emitLocal(SOCKET_EVENTS.GAME_COUNTDOWN, validCountdown);
    socket.emitLocal(SOCKET_EVENTS.GAME_COUNTDOWN, { bad: true });
    expect(onGameCountdown).toHaveBeenCalledTimes(1);
    expect(onGameCountdown).toHaveBeenCalledWith(validCountdown);

    const validStarted = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      roundNumber: 1,
      totalRegularRounds: 3,
      isSuddenDeath: false,
      targetWord: 'mountain',
      startedAt: '2026-12-03T00:00:05.000Z',
      endsAt: '2026-12-03T00:01:05.000Z',
    };
    socket.emitLocal(SOCKET_EVENTS.GAME_STARTED, validStarted);
    socket.emitLocal(SOCKET_EVENTS.GAME_STARTED, { bad: true });
    expect(onGameStarted).toHaveBeenCalledTimes(1);
    expect(onGameStarted).toHaveBeenCalledWith(validStarted);

    // Valid preset:message and reaction:received deliver; malformed are ignored
    const validPreset = {
      id: 'preset_1',
      roomId: 'room_1',
      senderGuestId: 'guest_1',
      senderUsername: 'Host_1',
      presetId: 'good_luck',
      text: 'Good luck!',
      sentAt: '2026-12-03T00:00:00.000Z',
    };
    socket.emitLocal(SOCKET_EVENTS.PRESET_MESSAGE, validPreset);
    socket.emitLocal(SOCKET_EVENTS.PRESET_MESSAGE, { bad: true });
    expect(onPresetMessage).toHaveBeenCalledTimes(1);
    expect(onPresetMessage).toHaveBeenCalledWith(validPreset);

    const validReaction = {
      id: 'react_1',
      roomId: 'room_1',
      fromGuestId: 'guest_1',
      emoji: '👏',
      sentAt: '2026-12-03T00:00:00.000Z',
    };
    socket.emitLocal(SOCKET_EVENTS.REACTION_RECEIVED, validReaction);
    socket.emitLocal(SOCKET_EVENTS.REACTION_RECEIVED, { emoji: 'invalid' });
    expect(onReactionReceived).toHaveBeenCalledTimes(1);
    expect(onReactionReceived).toHaveBeenCalledWith(validReaction);

    // Cleanup removes all listeners and disconnects
    cleanup();
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    expect(socket.listenerCount('connect')).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.ROOM_UPDATED)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.ROOM_CLOSED)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.ROOM_KICKED)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.PLAYER_UPDATED)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.GAME_COUNTDOWN)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.GAME_STARTED)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.CHAT_MESSAGE)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.PRESET_MESSAGE)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.REACTION_RECEIVED)).toBe(0);
  });

  it('applyPlayerUpdatedToRoom updates only the matching player and handles missing players or null room safely', () => {
    const twoPlayerRoom: RoomState = {
      ...sampleRoom,
      players: [
        sampleRoom.players[0]!,
        {
          guestId: 'guest_2',
          username: 'Guest_2',
          avatar: 'pencil',
          isHost: false,
          isReady: false,
          connectionStatus: 'connected',
          score: 10,
        },
      ],
    };

    const next = applyPlayerUpdatedToRoom(twoPlayerRoom, {
      ...twoPlayerRoom.players[1]!,
      isReady: true,
    });
    expect(next?.players[0]).toEqual(twoPlayerRoom.players[0]);
    expect(next?.players[1]?.isReady).toBe(true);
    expect(next?.settings).toEqual(twoPlayerRoom.settings);

    // Missing player leaves room reference unchanged
    const missing = applyPlayerUpdatedToRoom(twoPlayerRoom, {
      ...twoPlayerRoom.players[0]!,
      guestId: 'unknown_guest',
    });
    expect(missing).toBe(twoPlayerRoom);

    expect(
      applyPlayerUpdatedToRoom(null, twoPlayerRoom.players[0]!),
    ).toBeNull();
  });
});

describe('M3.7.1 session:replaced handling', () => {
  it('disables reconnection, disconnects superseded socket, surfaces persistent notice, and ignores subsequent reconnect events', () => {
    const socket = createMockSocket();
    const onConnectionState = vi.fn();
    const onSocketError = vi.fn();
    const onSessionReplaced = vi.fn();
    const loadCurrentRoom = vi.fn().mockResolvedValue(sampleRoom);

    const cleanup = bindRoomSocket(socket as unknown as TypedClientSocket, {
      onConnectionState,
      onSocketError,
      onRoomChange: vi.fn(),
      onJoinRequested: vi.fn(),
      onJoinApproved: vi.fn(),
      onJoinRejected: vi.fn(),
      onJoinExpired: vi.fn(),
      onHostTransferRequested: vi.fn(),
      onHostTransferAccepted: vi.fn(),
      onHostTransferNotice: vi.fn(),
      onRoomClosed: vi.fn(),
      onRoomKicked: vi.fn(),
      onSessionReplaced,
      loadCurrentRoom,
    });

    socket.emitLocal('connect');
    expect(onConnectionState).toHaveBeenLastCalledWith('connected');

    // Server sends session:replaced
    socket.emitLocal(SOCKET_EVENTS.SESSION_REPLACED, {
      reason: 'duplicate_tab',
    });

    expect(socket.io.reconnection).toHaveBeenCalledWith(false);
    expect(socket.io.opts.reconnection).toBe(false);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    expect(onConnectionState).toHaveBeenLastCalledWith('disconnected');
    expect(onSocketError).toHaveBeenLastCalledWith(
      'This session is now active in another tab.',
    );
    expect(onSessionReplaced).toHaveBeenCalledTimes(1);
    expect(onSessionReplaced).toHaveBeenCalledWith('duplicate_tab');

    // Duplicate session:replaced and subsequent connect / connect_error events are ignored
    socket.emitLocal(SOCKET_EVENTS.SESSION_REPLACED, {
      reason: 'duplicate_tab',
    });
    socket.emitLocal('connect');
    socket.emitLocal('connect_error', new Error('Should be ignored'));
    expect(onSessionReplaced).toHaveBeenCalledTimes(1);
    expect(loadCurrentRoom).not.toHaveBeenCalled();
    expect(onConnectionState).toHaveBeenLastCalledWith('disconnected');

    cleanup();
  });

  it('does not trigger onReconnectRoomSynced when loadCurrentRoom fails or resolves stale after a newer reconnect or cleanup', async () => {
    const socket = createMockSocket();
    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: (room: RoomState | null) => void;
    let callCount = 0;

    const loadCurrentRoom = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<RoomState | null>((_, reject) => {
          rejectFirst = reject;
        });
      }
      if (callCount === 2) {
        return new Promise<RoomState | null>((resolve) => {
          resolveSecond = resolve;
        });
      }
      return Promise.resolve({ ...sampleRoom, id: 'room_latest' });
    });

    const onRoomChange = vi.fn();
    const onReconnectRoomSynced = vi.fn();

    const cleanup = bindRoomSocket(socket as unknown as TypedClientSocket, {
      onConnectionState: vi.fn(),
      onSocketError: vi.fn(),
      onRoomChange,
      onJoinRequested: vi.fn(),
      onJoinApproved: vi.fn(),
      onJoinRejected: vi.fn(),
      onJoinExpired: vi.fn(),
      onHostTransferRequested: vi.fn(),
      onHostTransferAccepted: vi.fn(),
      onHostTransferNotice: vi.fn(),
      onRoomClosed: vi.fn(),
      onRoomKicked: vi.fn(),
      onReconnectRoomSynced,
      loadCurrentRoom,
    });

    // Initial connect
    socket.emitLocal('connect');
    expect(loadCurrentRoom).not.toHaveBeenCalled();

    // First reconnect fails
    socket.emitLocal('disconnect');
    socket.emitLocal('connect');
    rejectFirst(new Error('Network error'));
    await Promise.resolve();
    await Promise.resolve();
    expect(onReconnectRoomSynced).not.toHaveBeenCalled();

    // Second reconnect starts, then third reconnect supersedes it before second resolves
    socket.emitLocal('disconnect');
    socket.emitLocal('connect');
    socket.emitLocal('disconnect');
    socket.emitLocal('connect');
    await Promise.resolve();
    expect(onReconnectRoomSynced).toHaveBeenCalledTimes(1);
    expect(onReconnectRoomSynced).toHaveBeenCalledWith('room_latest');

    // Late resolution of second reconnect must be ignored
    resolveSecond(sampleRoom);
    await Promise.resolve();
    expect(onReconnectRoomSynced).toHaveBeenCalledTimes(1);
    expect(onRoomChange).not.toHaveBeenCalledWith(sampleRoom);

    cleanup();
  });
});
