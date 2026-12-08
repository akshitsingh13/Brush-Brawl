import {
  SOCKET_EVENTS,
  type DrawingSyncResponse,
  type RoomState,
} from '@draw-battle/shared';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine.js';
import {
  bindDrawingSyncLifecycle,
  createDrawingRecoveryBridge,
  createSocketDrawingRecoveryTransport,
} from '../src/features/drawing/hooks/useDrawingSync.js';
import { DraftOutboxStore } from '../src/features/drawing/sync/draftOutboxStore.js';
import {
  DrawingRecoveryCoordinator,
  type DrawingRecoveryScope,
  type DrawingRecoveryState,
} from '../src/features/drawing/sync/DrawingRecoveryCoordinator.js';
import {
  DrawingSyncController,
  type DrawingSyncSocket,
  type DrawingSyncState,
} from '../src/features/drawing/sync/DrawingSyncController.js';
import {
  bindRoomSocket,
  type TypedClientSocket,
} from '../src/features/room/useRoomSocket.js';

type Listener = (...args: unknown[]) => void;

function createMockRoomSocket(connected = true) {
  const listeners = new Map<string, Set<Listener>>();
  const emitted: Array<{
    event: string;
    payload: unknown;
    ack?: (response: unknown) => void;
  }> = [];

  const socket = {
    connected,
    io: {
      reconnection: vi.fn(),
      opts: { reconnection: true },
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
    connect: vi.fn(() => {
      socket.connected = true;
    }),
    disconnect: vi.fn(() => {
      socket.connected = false;
    }),
    emit: vi.fn(
      (event: string, payload: unknown, ack?: (response: unknown) => void) => {
        emitted.push({ event, payload, ack });
        return socket;
      },
    ),
    emitLocal(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
    emitted,
  };

  return socket;
}

function createMockSurface() {
  return {
    render: vi.fn(),
    destroy: vi.fn(),
    clearArtwork: vi.fn(),
    clearPreview: vi.fn(),
    captureArtworkSnapshot: vi.fn(() => ({}) as ImageData),
    restoreArtworkSnapshot: vi.fn(),
    capturePreviewSnapshot: vi.fn(() => ({}) as ImageData),
    restorePreviewSnapshot: vi.fn(),
    getArtworkContext: vi.fn(() => null),
    getPreviewContext: vi.fn(() => null),
    getMetrics: vi.fn(() => ({
      cssWidth: 1200,
      cssHeight: 900,
      dpr: 1,
      pixelWidth: 1200,
      pixelHeight: 900,
    })),
  } as unknown as ConstructorParameters<typeof DrawingEngine>[0]['surface'];
}

function makeRoom(id: string): RoomState {
  return {
    id,
    code: 'ABCD23',
    status: 'IN_ROUND',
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
        isReady: true,
        connectionStatus: 'connected',
        score: 0,
      },
    ],
    hostId: 'guest_1',
    joinOpen: false,
    createdAt: '2026-12-06T00:00:00.000Z',
  };
}

const SCOPE: DrawingRecoveryScope = {
  guestId: 'guest_1',
  roomId: 'room_1',
  roundId: 'round_1',
};

describe('M3.7.3d useDrawingSync & room recovery integration', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it('triggers recovery exactly once after successful room reconnect sync, skips failed sync, and deduplicates repeated reconnects', async () => {
    const socket = createMockRoomSocket(true);
    const engine = new DrawingEngine({
      surface: {
        ...createMockSurface(),
        clientToLogical: (x: number, y: number) => ({ x, y }),
      } as never,
    });
    const controller = new DrawingSyncController({
      socket: socket as unknown as DrawingSyncSocket,
      roomId: SCOPE.roomId,
      roundId: SCOPE.roundId,
    });
    const draftStore = new DraftOutboxStore({
      indexedDB: new IDBFactory(),
      keyRange: IDBKeyRange,
    });

    let releaseSync!: (res: DrawingSyncResponse) => void;
    let markSyncEntered!: () => void;
    const syncEntered = new Promise<void>((resolve) => {
      markSyncEntered = resolve;
    });
    const syncDrawing = vi.fn(
      () =>
        new Promise<DrawingSyncResponse>((resolve) => {
          releaseSync = resolve;
          markSyncEntered();
        }),
    );
    const coordinator = new DrawingRecoveryCoordinator({
      engine,
      controller,
      draftStore,
      transport: {
        isConnected: () => socket.connected,
        syncDrawing,
      },
    });
    const recoverSpy = vi.spyOn(coordinator, 'recover');

    let currentScope: DrawingRecoveryScope | null = SCOPE;
    const bridge = createDrawingRecoveryBridge({
      getScope: () => currentScope,
      getCoordinator: () => coordinator,
      getController: () => controller,
    });

    let rejectRoomLoad: ((err: Error) => void) | null = null;
    let resolveRoomLoad: ((room: RoomState | null) => void) | null = null;
    let attemptNum = 0;
    const loadCurrentRoom = vi.fn(() => {
      attemptNum += 1;
      if (attemptNum === 1) {
        return new Promise<RoomState | null>((_, reject) => {
          rejectRoomLoad = reject;
        });
      }
      if (attemptNum === 2) {
        return new Promise<RoomState | null>((resolve) => {
          resolveRoomLoad = resolve;
        });
      }
      return Promise.resolve(makeRoom(SCOPE.roomId));
    });

    const cleanupSocket = bindRoomSocket(
      socket as unknown as TypedClientSocket,
      {
        onConnectionState: vi.fn(),
        onSocketError: vi.fn(),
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
        onReconnectRoomSynced: (roomId) => {
          void bridge.handleReconnectRoomSynced(roomId);
        },
        onSessionReplaced: () => {
          bridge.handleSessionReplaced();
        },
        loadCurrentRoom,
      },
    );

    cleanups.push(() => {
      cleanupSocket();
      coordinator.destroy();
      controller.stop();
      draftStore.close();
      engine.destroy();
    });

    // Initial connect does not trigger room load or recovery
    socket.emitLocal('connect');
    expect(loadCurrentRoom).not.toHaveBeenCalled();
    expect(recoverSpy).not.toHaveBeenCalled();

    // 1st reconnect fails room sync -> must NOT trigger recovery
    socket.emitLocal('disconnect');
    socket.emitLocal('connect');
    rejectRoomLoad!(new Error('503 Unavailable'));
    await Promise.resolve();
    await Promise.resolve();
    expect(recoverSpy).not.toHaveBeenCalled();

    // 2nd reconnect: recovery must NOT start before room sync resolves
    socket.emitLocal('disconnect');
    socket.emitLocal('connect');
    expect(recoverSpy).not.toHaveBeenCalled();

    resolveRoomLoad!(makeRoom(SCOPE.roomId));
    await syncEntered;

    expect(recoverSpy).toHaveBeenCalledTimes(1);
    expect(recoverSpy).toHaveBeenCalledWith(SCOPE);
    expect(syncDrawing).toHaveBeenCalledTimes(1);
    expect(coordinator.getState().isInteractionAllowed).toBe(false);

    // 3rd reconnect while recovery is still in-flight must NOT start an overlapping sync
    socket.emitLocal('disconnect');
    socket.emitLocal('connect');
    await Promise.resolve();
    await Promise.resolve();
    expect(syncDrawing).toHaveBeenCalledTimes(1);

    // Finish the single active recovery
    releaseSync({
      mode: 'delta',
      roomId: SCOPE.roomId,
      roundId: SCOPE.roundId,
      lastSequence: -1,
      operations: [],
    });
    await vi.waitFor(() => {
      expect(coordinator.getState().isInteractionAllowed).toBe(true);
    });

    // Stale room callback for another room is ignored
    currentScope = { ...SCOPE, roomId: 'room_2' };
    const staleResult = await bridge.handleReconnectRoomSynced('room_1');
    expect(staleResult).toBeNull();
    expect(syncDrawing).toHaveBeenCalledTimes(1);
  });

  it('handles SESSION_REPLACED exactly once, cancels active recovery, stops controller, and exposes replaced', async () => {
    const socket = createMockRoomSocket(true);
    const engine = new DrawingEngine({
      surface: {
        ...createMockSurface(),
        clientToLogical: (x: number, y: number) => ({ x, y }),
      } as never,
    });
    const controller = new DrawingSyncController({
      socket: socket as unknown as DrawingSyncSocket,
      roomId: SCOPE.roomId,
      roundId: SCOPE.roundId,
    });
    const draftStore = new DraftOutboxStore({
      indexedDB: new IDBFactory(),
      keyRange: IDBKeyRange,
    });
    const coordinator = new DrawingRecoveryCoordinator({
      engine,
      controller,
      draftStore,
      transport: {
        isConnected: () => socket.connected,
        syncDrawing: () => new Promise<DrawingSyncResponse>(() => undefined),
      },
    });
    const handleReplacedSpy = vi.spyOn(coordinator, 'handleSessionReplaced');

    let replacedState = false;
    const bridge = createDrawingRecoveryBridge({
      getScope: () => SCOPE,
      getCoordinator: () => coordinator,
      getController: () => controller,
      onReplacedChange: (next) => {
        replacedState = next;
      },
    });

    const cleanupSocket = bindRoomSocket(
      socket as unknown as TypedClientSocket,
      {
        onConnectionState: vi.fn(),
        onSocketError: vi.fn(),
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
        onSessionReplaced: () => {
          bridge.handleSessionReplaced();
        },
        loadCurrentRoom: vi.fn().mockResolvedValue(makeRoom(SCOPE.roomId)),
      },
    );

    cleanups.push(() => {
      cleanupSocket();
      coordinator.destroy();
      controller.stop();
      draftStore.close();
      engine.destroy();
    });

    socket.emitLocal('connect');
    const recoveryPromise = bridge.recover();
    await new Promise((r) => setTimeout(r, 10));
    expect(coordinator.getState().isInteractionAllowed).toBe(false);

    // Emit SESSION_REPLACED twice — recovery integration must only be notified once
    socket.emitLocal(SOCKET_EVENTS.SESSION_REPLACED, {
      reason: 'duplicate_tab',
    });
    socket.emitLocal(SOCKET_EVENTS.SESSION_REPLACED, {
      reason: 'duplicate_tab',
    });

    const recRes = await recoveryPromise;
    expect(recRes).toMatchObject({ ok: false, reason: 'session_replaced' });
    expect(handleReplacedSpy).toHaveBeenCalledTimes(1);
    expect(replacedState).toBe(true);
    expect(bridge.isReplaced()).toBe(true);
    expect(coordinator.getState().status).toBe('failed');
    expect(coordinator.getState().isInteractionAllowed).toBe(false);
    expect(controller.flush()).toBe(false);
  });

  it('cleans up listeners on unmount while preserving externally owned controller and coordinator', () => {
    const socket = createMockRoomSocket(true);
    const engine = new DrawingEngine({
      surface: {
        ...createMockSurface(),
        clientToLogical: (x: number, y: number) => ({ x, y }),
      } as never,
    });
    const controller = new DrawingSyncController({
      socket: socket as unknown as DrawingSyncSocket,
      roomId: SCOPE.roomId,
      roundId: SCOPE.roundId,
    });
    const draftStore = new DraftOutboxStore({
      indexedDB: new IDBFactory(),
      keyRange: IDBKeyRange,
    });
    const coordinator = new DrawingRecoveryCoordinator({
      engine,
      controller,
      draftStore,
      transport: {
        isConnected: () => true,
        syncDrawing: async () => ({
          mode: 'delta',
          roomId: SCOPE.roomId,
          roundId: SCOPE.roundId,
          lastSequence: -1,
          operations: [],
        }),
      },
    });

    const stopSpy = vi.spyOn(controller, 'stop');
    const destroySpy = vi.spyOn(coordinator, 'destroy');
    const onSyncState = vi.fn<(s: DrawingSyncState) => void>();
    const onRecoveryState = vi.fn<(s: DrawingRecoveryState) => void>();

    const cleanupExternal = bindDrawingSyncLifecycle({
      controller,
      isInternallyOwned: false,
      onState: onSyncState,
      engine,
      recoveryCoordinator: coordinator,
      isCoordinatorInternallyOwned: false,
      onRecoveryState,
    });

    expect(onSyncState).toHaveBeenCalledTimes(1);
    expect(onRecoveryState).toHaveBeenCalledTimes(1);

    cleanupExternal();

    // External controller and coordinator are NOT stopped/destroyed
    expect(stopSpy).not.toHaveBeenCalled();
    expect(destroySpy).not.toHaveBeenCalled();

    // Listeners were removed (subsequent mutations do not invoke unmounted callbacks)
    controller.markLocked();
    coordinator.cancel();
    expect(onSyncState).toHaveBeenCalledTimes(1);
    expect(onRecoveryState).toHaveBeenCalledTimes(1);

    // Internal ownership DOES stop controller and destroy coordinator on cleanup
    const internalCtrl = new DrawingSyncController({
      socket: socket as unknown as DrawingSyncSocket,
      roomId: SCOPE.roomId,
      roundId: SCOPE.roundId,
    });
    const internalCoord = new DrawingRecoveryCoordinator({
      engine,
      controller: internalCtrl,
      draftStore,
      transport: {
        isConnected: () => true,
        syncDrawing: async () => ({
          mode: 'delta',
          roomId: SCOPE.roomId,
          roundId: SCOPE.roundId,
          lastSequence: -1,
          operations: [],
        }),
      },
    });
    const internalStopSpy = vi.spyOn(internalCtrl, 'stop');
    const internalDestroySpy = vi.spyOn(internalCoord, 'destroy');

    const cleanupInternal = bindDrawingSyncLifecycle({
      controller: internalCtrl,
      isInternallyOwned: true,
      onState: vi.fn(),
      engine,
      recoveryCoordinator: internalCoord,
      isCoordinatorInternallyOwned: true,
      onRecoveryState: vi.fn(),
    });
    cleanupInternal();

    expect(internalStopSpy).toHaveBeenCalledTimes(1);
    expect(internalDestroySpy).toHaveBeenCalledTimes(1);

    coordinator.destroy();
    controller.stop();
    draftStore.close();
    engine.destroy();
  });

  it('adapts Socket.IO drawing:sync in createSocketDrawingRecoveryTransport and rejects disconnected or error acks', async () => {
    const socket = createMockRoomSocket(false);
    const transport = createSocketDrawingRecoveryTransport(
      () => socket as unknown as DrawingSyncSocket,
    );

    expect(transport.isConnected()).toBe(false);
    await expect(
      transport.syncDrawing({
        roomId: SCOPE.roomId,
        roundId: SCOPE.roundId,
        lastKnownSequence: -1,
      }),
    ).rejects.toThrow(/disconnected/i);

    socket.connected = true;
    expect(transport.isConnected()).toBe(true);

    const syncPromise = transport.syncDrawing({
      roomId: SCOPE.roomId,
      roundId: SCOPE.roundId,
      lastKnownSequence: -1,
    });
    expect(socket.emitted).toHaveLength(1);
    expect(socket.emitted[0]!.event).toBe(SOCKET_EVENTS.DRAWING_SYNC);
    socket.emitted[0]!.ack?.({
      ok: true,
      data: {
        mode: 'delta',
        roomId: SCOPE.roomId,
        roundId: SCOPE.roundId,
        lastSequence: -1,
        operations: [],
      },
    });

    await expect(syncPromise).resolves.toMatchObject({
      mode: 'delta',
      roomId: SCOPE.roomId,
      lastSequence: -1,
    });
  });

  it('resumes an internally owned controller when re-bound after engine transitions from null to ready', () => {
    const socket = createMockRoomSocket(true);
    const controller = new DrawingSyncController({
      socket: socket as unknown as DrawingSyncSocket,
      roomId: SCOPE.roomId,
      roundId: SCOPE.roundId,
    });
    const engine = new DrawingEngine({ surface: createMockSurface() });

    // First mount with engine: null, then cleanup runs when engine becomes ready
    const cleanupInitial = bindDrawingSyncLifecycle({
      controller,
      isInternallyOwned: true,
      onState: vi.fn(),
      engine: null,
    });
    cleanupInitial();

    // Second bind with ready engine must resume controller so drawn strokes enqueue
    const cleanupReady = bindDrawingSyncLifecycle({
      controller,
      isInternallyOwned: true,
      onState: vi.fn(),
      engine,
    });

    const enqueued = controller.enqueue({
      clientOperationId: 'op_after_rebind',
      operation: {
        sequence: 1,
        type: 'stroke',
        tool: 'brush',
        color: '#111827',
        size: 4,
        opacity: 1,
        points: [
          { x: 0.2, y: 0.2 },
          { x: 0.4, y: 0.4 },
        ],
      },
    });
    expect(enqueued).toBe(true);
    expect(controller.getState().pendingCount).toBe(1);

    cleanupReady();
    engine.destroy();
  });
});
