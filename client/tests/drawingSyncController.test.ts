import {
  MAX_DRAWING_BATCH_BYTES,
  MAX_DRAWING_BATCH_SIZE,
  SOCKET_EVENTS,
  type DrawingBatchAck,
  type DrawingBatchPayload,
  type DrawingCommandOperation,
  type SocketAck,
} from '@draw-battle/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine.js';
import { bindDrawingSyncLifecycle } from '../src/features/drawing/hooks/useDrawingSync.js';
import {
  DrawingSyncController,
  type DrawingSyncSocket,
} from '../src/features/drawing/sync/DrawingSyncController.js';

function createMock2dContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    stroke: vi.fn(),
    getImageData: vi.fn(() => ({
      width: 1200,
      height: 900,
      data: new Uint8ClampedArray(4),
    })),
    putImageData: vi.fn(),
    fillStyle: '#ffffff',
    strokeStyle: '#242238',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 6,
    lineCap: 'round',
    lineJoin: 'round',
    imageSmoothingEnabled: true,
  };
}

function createMockSurface(): CanvasSurface {
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 1200,
      height: 900,
      getContext: () => createMock2dContext(),
    }),
  });
  return new CanvasSurface();
}

function createMockSocket() {
  const emitted: Array<{
    event: string;
    payload: DrawingBatchPayload;
    ack?: (response: SocketAck<DrawingBatchAck>) => void;
  }> = [];

  const socket: DrawingSyncSocket & {
    connected: boolean;
    emitted: typeof emitted;
  } = {
    connected: true,
    emitted,
    emit: ((
      event: string,
      payload: DrawingBatchPayload,
      ack?: (response: SocketAck<DrawingBatchAck>) => void,
    ) => {
      emitted.push({ event, payload, ack });
      return socket;
    }) as unknown as DrawingSyncSocket['emit'],
  };

  return socket;
}

const makeStroke = (seq = 0, pointCount = 2): DrawingCommandOperation => ({
  type: 'stroke',
  sequence: seq,
  tool: 'brush',
  color: '#242238',
  size: 6,
  opacity: 100,
  points: Array.from({ length: pointCount }, (_, i) => ({
    x: Math.min(1, i * 0.0001),
    y: 0.25,
  })),
});

describe('M3.6.3 DrawingSyncController & DrawingEngine integration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('enqueues commands, prevents duplicates, and forms 1-op and 25-op batches in order', () => {
    const socket = createMockSocket();
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 100,
    });

    // 1-op enqueue + duplicate prevention
    expect(
      controller.enqueue({
        clientOperationId: 'op_1',
        operation: makeStroke(0),
      }),
    ).toBe(true);
    expect(
      controller.enqueue({
        clientOperationId: 'op_1',
        operation: makeStroke(0),
      }),
    ).toBe(false);
    expect(controller.getState().pendingCount).toBe(1);

    vi.advanceTimersByTime(100);
    expect(socket.emitted).toHaveLength(1);
    expect(socket.emitted[0]!.event).toBe(SOCKET_EVENTS.DRAWING_BATCH);
    expect(socket.emitted[0]!.payload.operations).toHaveLength(1);

    // Ack op_1
    socket.emitted[0]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'op_1', sequence: 0 }],
      },
    });
    expect(controller.getState().pendingCount).toBe(0);
    expect(controller.getState().lastKnownSequence).toBe(0);

    // Duplicate enqueue of already-acknowledged ID is ignored
    expect(
      controller.enqueue({
        clientOperationId: 'op_1',
        operation: makeStroke(0),
      }),
    ).toBe(false);

    // Enqueue 30 commands -> immediately flushes batch of 25, then second batch of 5 after ack
    for (let i = 0; i < 30; i++) {
      controller.enqueue({
        clientOperationId: `batch_op_${i}`,
        operation: makeStroke(i),
      });
    }
    expect(socket.emitted).toHaveLength(2);
    expect(socket.emitted[1]!.payload.operations).toHaveLength(
      MAX_DRAWING_BATCH_SIZE,
    );
    expect(
      socket.emitted[1]!.payload.operations.map((o) => o.clientOperationId),
    ).toEqual(Array.from({ length: 25 }, (_, i) => `batch_op_${i}`));

    // Ack first 25 -> automatically flushes remaining 5 in order
    socket.emitted[1]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 25,
        accepted: Array.from({ length: 25 }, (_, i) => ({
          clientOperationId: `batch_op_${i}`,
          sequence: i + 1,
        })),
      },
    });
    expect(socket.emitted).toHaveLength(3);
    expect(socket.emitted[2]!.payload.operations).toHaveLength(5);
    expect(
      socket.emitted[2]!.payload.operations.map((o) => o.clientOperationId),
    ).toEqual([
      'batch_op_25',
      'batch_op_26',
      'batch_op_27',
      'batch_op_28',
      'batch_op_29',
    ]);

    controller.destroy();
  });

  it('splits batches to respect the 128 KB serialized payload limit', () => {
    const socket = createMockSocket();
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_bytes',
      roundId: 'round_bytes',
      batchDelayMs: 50,
    });

    // Each stroke with 2500 points is ~80 KB; 2 strokes exceed 128 KB, so they must split
    const bigStroke = makeStroke(0, 2500);
    controller.enqueue({ clientOperationId: 'big_1', operation: bigStroke });
    controller.enqueue({ clientOperationId: 'big_2', operation: bigStroke });

    vi.advanceTimersByTime(50);
    expect(socket.emitted).toHaveLength(1);
    expect(socket.emitted[0]!.payload.operations).toHaveLength(1);
    expect(
      new TextEncoder().encode(JSON.stringify(socket.emitted[0]!.payload))
        .length,
    ).toBeLessThanOrEqual(MAX_DRAWING_BATCH_BYTES);

    socket.emitted[0]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'big_1', sequence: 0 }],
      },
    });
    expect(socket.emitted).toHaveLength(2);
    expect(socket.emitted[1]!.payload.operations).toHaveLength(1);
    expect(socket.emitted[1]!.payload.operations[0]!.clientOperationId).toBe(
      'big_2',
    );

    controller.destroy();
  });

  it('handles partial acknowledgements, duplicate acknowledgements, and malformed acknowledgements safely', () => {
    const socket = createMockSocket();
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_ack',
      roundId: 'round_ack',
      batchDelayMs: 50,
      baseRetryDelayMs: 200,
    });

    controller.enqueue({ clientOperationId: 'a_1', operation: makeStroke(0) });
    controller.enqueue({ clientOperationId: 'a_2', operation: makeStroke(1) });
    vi.advanceTimersByTime(50);
    expect(socket.emitted).toHaveLength(1);

    // Partial ack: only a_1 confirmed, a_2 preserved and immediately retried
    socket.emitted[0]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 'a_1', sequence: 0 }],
      },
    });
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['a_2']);
    expect(socket.emitted).toHaveLength(2);

    // Malformed ack -> treated as sync error, a_2 preserved and retried with backoff
    socket.emitted[1]!.ack?.({
      ok: true,
      data: { bad: true } as unknown as DrawingBatchAck,
    });
    expect(controller.getState().status).toBe('error');
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['a_2']);

    vi.advanceTimersByTime(200);
    expect(socket.emitted).toHaveLength(3);

    // Duplicate ack callback on already-processed batch is ignored safely
    socket.emitted[2]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 1,
        accepted: [{ clientOperationId: 'a_2', sequence: 1 }],
      },
    });
    socket.emitted[2]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 1,
        accepted: [{ clientOperationId: 'a_2', sequence: 1 }],
      },
    });
    expect(controller.getState().pendingCount).toBe(0);
    expect(controller.getState().status).toBe('idle');

    controller.destroy();
  });

  it('retries timeouts with identical IDs, prevents overlapping batches, preserves outbox on disconnect, and stops on permanent errors', () => {
    const socket = createMockSocket();
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_retry',
      roundId: 'round_retry',
      batchDelayMs: 50,
      ackTimeoutMs: 1_000,
      baseRetryDelayMs: 250,
      maxRetryDelayMs: 2_000,
    });

    controller.enqueue({ clientOperationId: 'r_1', operation: makeStroke(0) });
    vi.advanceTimersByTime(50);
    expect(socket.emitted).toHaveLength(1);

    // Enqueue r_2 while r_1 is inFlight -> must NOT overlap
    controller.enqueue({ clientOperationId: 'r_2', operation: makeStroke(1) });
    expect(controller.flush()).toBe(false);
    expect(socket.emitted).toHaveLength(1);

    // Timeout triggers retry with backoff using identical IDs
    vi.advanceTimersByTime(1_000);
    expect(controller.getState().status).toBe('error');
    vi.advanceTimersByTime(250);
    expect(socket.emitted).toHaveLength(2);
    expect(
      socket.emitted[1]!.payload.operations.map((o) => o.clientOperationId),
    ).toEqual(['r_1', 'r_2']);

    // Temporary disconnection preserves pending commands without discarding
    socket.connected = false;
    controller.handleDisconnected();
    expect(controller.getState().status).toBe('disconnected');
    expect(controller.getState().pendingCount).toBe(2);

    // Reconnected -> manual flush succeeds
    socket.connected = true;
    expect(controller.flush()).toBe(true);
    expect(socket.emitted).toHaveLength(3);

    // Permanent CONFLICT error stops retrying indefinitely
    socket.emitted[2]!.ack?.({
      ok: false,
      error: { code: 'CONFLICT', message: 'Stream is locked.' },
    });
    expect(controller.getState().status).toBe('locked');
    vi.advanceTimersByTime(20_000);
    expect(socket.emitted).toHaveLength(3);

    controller.destroy();
  });

  it('integrates with DrawingEngine for responsive drawing, undo/redo target IDs, presentation exclusion, and round-change isolation', () => {
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const socket = createMockSocket();
    const surface = createMockSurface();
    const displayCanvas = {
      width: 600,
      height: 450,
      clientWidth: 600,
      clientHeight: 450,
      getContext: () => createMock2dContext(),
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 600,
        height: 450,
        right: 600,
        bottom: 450,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as unknown as HTMLCanvasElement;
    const engine = new DrawingEngine({ surface });
    const detach = engine.attach(displayCanvas);
    engine.resize(600, 450, 1);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_eng',
      roundId: 'round_A',
      batchDelayMs: 50,
    });
    controller.attachEngine(engine);

    // Presentation-only changes do not enqueue commands
    engine.zoomAt(2);
    engine.toggleGrid();
    engine.setBrushStyle({ brushSize: 12 });
    expect(controller.getState().pendingCount).toBe(0);

    // Draw stroke immediately without waiting for server ack
    engine.beginStroke(1, 100, 100);
    engine.extendStroke(1, [{ clientX: 200, clientY: 200 }]);
    expect(engine.endStroke(1)).toBe(true);
    expect(engine.getOperations()).toHaveLength(1);
    expect(controller.getState().pendingCount).toBe(1);

    // Clear, undo clear, redo clear
    expect(engine.clear()).toBe(true);
    expect(engine.undo()).toBe(true);
    expect(engine.redo()).toBe(true);
    expect(controller.getState().pendingCount).toBe(4);

    vi.advanceTimersByTime(50);
    expect(socket.emitted).toHaveLength(1);
    const ops = socket.emitted[0]!.payload.operations;
    expect(ops).toHaveLength(4);
    expect(ops[0]!.operation.type).toBe('stroke');
    expect(ops[1]!.operation.type).toBe('clear');
    expect(ops[2]!.operation).toMatchObject({
      type: 'undo',
      targetClientOperationId: ops[1]!.clientOperationId,
    });
    expect(ops[3]!.operation).toMatchObject({
      type: 'redo',
      targetClientOperationId: ops[1]!.clientOperationId,
    });

    // Round change preserves old pending commands in round_A and isolates round_B
    controller.setRoundContext({ roomId: 'room_eng', roundId: 'round_B' });
    expect(controller.getState().pendingCount).toBe(0);
    expect(
      controller
        .getPendingCommands({ roomId: 'room_eng', roundId: 'round_A' })
        .map((c) => c.clientOperationId),
    ).toEqual(ops.map((o) => o.clientOperationId));
    // Late ack from round_A is ignored
    socket.emitted[0]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 3,
        accepted: ops.map((o, idx) => ({
          clientOperationId: o.clientOperationId,
          sequence: idx,
        })),
      },
    });
    expect(controller.getState().lastKnownSequence).toBe(-1);

    detach();
    engine.destroy();
    controller.destroy();
  });

  it('preserves pending and in-flight commands across round switches, socket replacement, and cleanup without leaking into new rounds', () => {
    const socket1 = createMockSocket();
    const controller = new DrawingSyncController({
      socket: socket1,
      roomId: 'room_life',
      roundId: 'round_1',
      batchDelayMs: 50,
      ackTimeoutMs: 1_000,
      baseRetryDelayMs: 250,
    });

    // 1. Round change with an in-flight batch and additional pending command
    controller.enqueue({
      clientOperationId: 'r1_op1',
      operation: makeStroke(0),
    });
    vi.advanceTimersByTime(50);
    expect(socket1.emitted).toHaveLength(1); // r1_op1 is now inFlight
    controller.enqueue({
      clientOperationId: 'r1_op2',
      operation: makeStroke(1),
    });

    controller.setRoundContext({ roomId: 'room_life', roundId: 'round_2' });
    // Old-round commands are preserved in round_1 (with r1_op1 reverted to pending), not discarded
    expect(
      controller
        .getPendingCommands({ roomId: 'room_life', roundId: 'round_1' })
        .map((c) => c.clientOperationId),
    ).toEqual(['r1_op1', 'r1_op2']);
    expect(controller.getState().pendingCount).toBe(0);

    // Advance timers well past ackTimeoutMs -> round_1 must NOT auto-retry under round_2
    vi.advanceTimersByTime(5_000);
    expect(socket1.emitted).toHaveLength(1);

    // Enqueue a command in round_2 -> batch contains ONLY round_2 commands
    controller.enqueue({
      clientOperationId: 'r2_op1',
      operation: makeStroke(0),
    });
    vi.advanceTimersByTime(50);
    expect(socket1.emitted).toHaveLength(2);
    expect(socket1.emitted[1]!.payload.roomId).toBe('room_life');
    expect(socket1.emitted[1]!.payload.roundId).toBe('round_2');
    expect(
      socket1.emitted[1]!.payload.operations.map((o) => o.clientOperationId),
    ).toEqual(['r2_op1']);

    // 2. Socket replacement preserves pending commands and flushes on the new socket
    const socket2 = createMockSocket();
    controller.setSocket(socket2);
    expect(
      controller
        .getPendingCommands({ roomId: 'room_life', roundId: 'round_2' })
        .map((c) => c.clientOperationId),
    ).toEqual(['r2_op1']);
    expect(controller.flush()).toBe(true);
    expect(socket2.emitted).toHaveLength(1);
    expect(
      socket2.emitted[0]!.payload.operations.map((o) => o.clientOperationId),
    ).toEqual(['r2_op1']);

    // 3. Cleanup (stop / destroy) does NOT silently erase unacknowledged commands
    controller.stop();
    expect(
      controller
        .getPendingCommands({ roomId: 'room_life', roundId: 'round_1' })
        .map((c) => c.clientOperationId),
    ).toEqual(['r1_op1', 'r1_op2']);
    expect(
      controller
        .getPendingCommands({ roomId: 'room_life', roundId: 'round_2' })
        .map((c) => c.clientOperationId),
    ).toEqual(['r2_op1']);

    // Explicit discard removes only the targeted round
    controller.discardRoundOutbox('room_life', 'round_1');
    expect(
      controller.getPendingCommands({
        roomId: 'room_life',
        roundId: 'round_1',
      }),
    ).toEqual([]);
    expect(
      controller
        .getPendingCommands({ roomId: 'room_life', roundId: 'round_2' })
        .map((c) => c.clientOperationId),
    ).toEqual(['r2_op1']);
  });

  it('supports controller reactivation after stop(), rejects late acks from previous socket, and respects external vs internal ownership cleanup', () => {
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const socket1 = createMockSocket();
    const controller = new DrawingSyncController({
      socket: socket1,
      roomId: 'room_own',
      roundId: 'round_1',
      batchDelayMs: 50,
    });

    // 1. Late ack from a previous socket cannot mutate active round state
    controller.enqueue({
      clientOperationId: 's_op1',
      operation: makeStroke(0),
    });
    vi.advanceTimersByTime(50);
    expect(socket1.emitted).toHaveLength(1);

    const socket2 = createMockSocket();
    controller.setSocket(socket2);
    // Late ack from socket1 arrives after socket2 took over -> must be ignored
    socket1.emitted[0]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 's_op1', sequence: 0 }],
      },
    });
    expect(controller.getState().pendingCount).toBe(1);
    expect(controller.getState().lastKnownSequence).toBe(-1);

    // 2. After stop(), controller can be deliberately reactivated via resume() and flush retained commands
    controller.stop();
    expect(controller.flush()).toBe(false);
    controller.resume();
    expect(controller.flush()).toBe(true);
    expect(socket2.emitted).toHaveLength(1);
    socket2.emitted[0]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 0,
        accepted: [{ clientOperationId: 's_op1', sequence: 0 }],
      },
    });
    expect(controller.getState().pendingCount).toBe(0);
    expect(controller.getState().lastKnownSequence).toBe(0);

    // 3. Ownership cleanup: externally owned controller is NOT stopped and stays usable
    const engine = new DrawingEngine({ surface: createMockSurface() });
    const onState = vi.fn();
    const cleanupExternal = bindDrawingSyncLifecycle({
      controller,
      isInternallyOwned: false,
      onState,
      engine,
    });
    cleanupExternal();

    // External controller still accepts and flushes commands after hook cleanup
    controller.enqueue({
      clientOperationId: 'ext_op',
      operation: makeStroke(1),
    });
    expect(controller.flush()).toBe(true);
    expect(socket2.emitted).toHaveLength(2);

    // Internally owned controller IS stopped on hook cleanup
    const internalController = new DrawingSyncController({
      socket: socket2,
      roomId: 'room_own',
      roundId: 'round_2',
      batchDelayMs: 50,
    });
    const cleanupInternal = bindDrawingSyncLifecycle({
      controller: internalController,
      isInternallyOwned: true,
      onState: vi.fn(),
      engine,
    });
    internalController.enqueue({
      clientOperationId: 'int_op',
      operation: makeStroke(0),
    });
    cleanupInternal();
    expect(internalController.flush()).toBe(false);
    expect(internalController.getPendingCommands()).toHaveLength(1);

    engine.destroy();
  });

  it('M3.7.2c: handoffs restored sequence from DrawingEngine without emitting restored ops and assigns next local sequence', () => {
    const socket = createMockSocket(true);
    const displayCanvas = {
      width: 600,
      height: 450,
      clientWidth: 600,
      clientHeight: 450,
      getContext: vi.fn(() => null),
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 600,
        height: 450,
        right: 600,
        bottom: 450,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as unknown as HTMLCanvasElement;
    const engine = new DrawingEngine({ surface: createMockSurface() });
    const detachDisplay = engine.attach(displayCanvas);
    engine.resize(600, 450, 1);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 50,
    });
    const detach = controller.attachEngine(engine);

    const restored = engine.loadSnapshotState(
      {
        version: 1,
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        lastSequence: 2,
        baseOperations: [
          {
            clientOperationId: 'base_0',
            sequence: 0,
            operation: makeStroke(0),
          },
        ],
        undoableOperations: [
          { clientOperationId: 'u_1', sequence: 1, operation: makeStroke(1) },
        ],
        redoOperations: [
          { clientOperationId: 'r_2', sequence: 2, operation: makeStroke(2) },
        ],
        createdAt: '2026-12-06T00:00:00.000Z',
      },
      [
        {
          clientOperationId: 'sub_3',
          sequence: 3,
          operation: makeStroke(3),
        },
      ],
    );

    expect(socket.emitted).toHaveLength(0);
    expect(controller.getPendingCommands()).toHaveLength(0);

    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: restored.lastSequence,
      knownAcceptedOperations: restored.knownAcceptedOperations,
    });

    expect(controller.getState()).toEqual({
      status: 'idle',
      pendingCount: 0,
      lastKnownSequence: 3,
      lastError: null,
    });

    // Re-enqueuing an already-known restored ID is ignored
    expect(
      controller.enqueue({
        clientOperationId: 'u_1',
        operation: makeStroke(1),
      }),
    ).toBe(false);

    // Next local stroke gets sequence 4 and flushes cleanly
    engine.beginStroke(1, 100, 100);
    engine.endStroke(1);
    expect(controller.getPendingCommands()[0]!.operation.sequence).toBe(4);
    expect(controller.flush()).toBe(true);
    expect(socket.emitted).toHaveLength(1);

    detach();
    detachDisplay();
    controller.stop();
    engine.destroy();
  });

  it('M3.7.2c: reconciles known accepted identities, preserves unmatched pending ops in FIFO order, and keeps historical undo/redo unreconciled', () => {
    const socket = createMockSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 50,
    });

    // Client has: stroke_1 (lost ack, in snapshot at seq 0), undo_1 (lost ack, NOT in snapshot), offline_2 (unacked)
    controller.enqueue({
      clientOperationId: 'stroke_1',
      operation: makeStroke(0),
    });
    controller.enqueue({
      clientOperationId: 'undo_1',
      operation: {
        type: 'undo',
        sequence: 0,
        targetClientOperationId: 'stroke_1',
      },
    });
    controller.enqueue({
      clientOperationId: 'offline_2',
      operation: makeStroke(1),
    });

    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 1,
      knownAcceptedOperations: [{ clientOperationId: 'stroke_1', sequence: 0 }],
    });

    // stroke_1 is reconciled; undo_1 (absent from snapshot) and offline_2 remain in FIFO order
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['undo_1', 'offline_2']);
    expect(controller.getState().pendingCount).toBe(2);
    expect(controller.getState().lastKnownSequence).toBe(1);

    // Subsequent command appends after existing pending items in FIFO order
    controller.enqueue({
      clientOperationId: 'new_3',
      operation: makeStroke(2),
    });
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['undo_1', 'offline_2', 'new_3']);

    controller.stop();
  });

  it('M3.7.2c: rejects pre-handoff late acknowledgements using epoch invalidation', () => {
    const socket = createMockSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 50,
    });

    controller.enqueue({
      clientOperationId: 'op_0',
      operation: makeStroke(0),
    });
    expect(controller.flush()).toBe(true);
    const staleAck = socket.emitted[0]!.ack!;

    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 5,
      knownAcceptedOperations: [{ clientOperationId: 'snap_5', sequence: 5 }],
    });

    // Late ack from pre-handoff batch must be ignored
    staleAck({
      ok: true,
      data: {
        lastAcceptedSequence: 99,
        accepted: [{ clientOperationId: 'op_0', sequence: 99 }],
      },
    });

    expect(controller.getState().lastKnownSequence).toBe(5);
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['op_0']);

    controller.stop();
  });

  it('M3.7.2c: enforces validation atomically for stopped controller, wrong room/round, stale sequence, conflicting IDs/sequences, and repeated handoffs', () => {
    const socket = createMockSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 50,
    });

    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 2,
      knownAcceptedOperations: [
        { clientOperationId: 'op_0', sequence: 0 },
        { clientOperationId: 'op_2', sequence: 2 },
      ],
    });

    // Repeated identical handoff is idempotent
    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 2,
      knownAcceptedOperations: [
        { clientOperationId: 'op_0', sequence: 0 },
        { clientOperationId: 'op_2', sequence: 2 },
      ],
    });

    // Enqueue pending op and start an in-flight batch to verify atomicity on error
    controller.enqueue({
      clientOperationId: 'pending_3',
      operation: makeStroke(3),
    });
    expect(controller.flush()).toBe(true);

    // Wrong room/round
    expect(() =>
      controller.applyRestoredSnapshotState({
        roomId: 'room_other',
        roundId: 'round_1',
        lastSequence: 3,
      }),
    ).toThrow(/does not match/i);

    // Stale sequence (< lastKnownSequence)
    expect(() =>
      controller.applyRestoredSnapshotState({
        roomId: 'room_1',
        roundId: 'round_1',
        lastSequence: 1,
      }),
    ).toThrow(/stale snapshot/i);

    // Conflicting sequence for existing ID
    expect(() =>
      controller.applyRestoredSnapshotState({
        roomId: 'room_1',
        roundId: 'round_1',
        lastSequence: 3,
        knownAcceptedOperations: [{ clientOperationId: 'op_0', sequence: 1 }],
      }),
    ).toThrow(/Conflicting sequence/i);

    // Conflicting ID for existing sequence
    expect(() =>
      controller.applyRestoredSnapshotState({
        roomId: 'room_1',
        roundId: 'round_1',
        lastSequence: 3,
        knownAcceptedOperations: [
          { clientOperationId: 'other_id', sequence: 2 },
        ],
      }),
    ).toThrow(/Conflicting clientOperationId/i);

    // Out-of-range sequence > lastSequence
    expect(() =>
      controller.applyRestoredSnapshotState({
        roomId: 'room_1',
        roundId: 'round_1',
        lastSequence: 3,
        knownAcceptedOperations: [{ clientOperationId: 'op_9', sequence: 9 }],
      }),
    ).toThrow(/invalid sequence/i);

    // Controller state and in-flight batch must remain untouched after failed validations
    expect(controller.getState().lastKnownSequence).toBe(2);
    expect(controller.getState().status).toBe('syncing');
    expect(controller.getPendingCommands()).toHaveLength(1);

    // Original in-flight ack still succeeds (epoch was NOT bumped on failed validations)
    socket.emitted[0]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 3,
        accepted: [{ clientOperationId: 'pending_3', sequence: 3 }],
      },
    });
    expect(controller.getState().lastKnownSequence).toBe(3);
    expect(controller.getState().pendingCount).toBe(0);

    // Stopped controller rejects; resume() restores ability to hand off and switch sockets
    controller.stop();
    expect(() =>
      controller.applyRestoredSnapshotState({
        roomId: 'room_1',
        roundId: 'round_1',
        lastSequence: 4,
      }),
    ).toThrow(/stopped/i);

    controller.resume();
    const socket2 = createMockSocket(true);
    controller.setSocket(socket2);
    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 4,
      knownAcceptedOperations: [{ clientOperationId: 'op_4', sequence: 4 }],
    });
    expect(controller.getState().lastKnownSequence).toBe(4);

    controller.stop();
  });

  it('M3.7.2c: schedules batch flush for remaining pending commands after handoff and respects locked, disconnected, and no-duplicate-timer guards', () => {
    vi.useFakeTimers();
    const socket = createMockSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 50,
      syncIntervalMs: 10_000,
    });

    controller.enqueue({
      clientOperationId: 'op_0',
      operation: makeStroke(0),
    });
    controller.enqueue({
      clientOperationId: 'op_1',
      operation: makeStroke(1),
    });
    controller.enqueue({
      clientOperationId: 'op_2',
      operation: makeStroke(2),
    });
    expect(controller.flush()).toBe(true);
    expect(socket.emitted).toHaveLength(1);

    // Handoff reconciles op_0, returns op_1 & op_2 to pending, and schedules batch flush
    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 0,
      knownAcceptedOperations: [{ clientOperationId: 'op_0', sequence: 0 }],
    });
    // Repeated handoff must not create duplicate batch timers
    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 0,
      knownAcceptedOperations: [{ clientOperationId: 'op_0', sequence: 0 }],
    });

    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['op_1', 'op_2']);
    expect(socket.emitted).toHaveLength(1);

    // Advance by batchDelayMs (50ms): emits exactly one batch with ['op_1', 'op_2'] in FIFO order
    vi.advanceTimersByTime(50);
    expect(socket.emitted).toHaveLength(2);
    expect(
      socket.emitted[1]!.payload.operations.map((o) => o.clientOperationId),
    ).toEqual(['op_1', 'op_2']);

    socket.emitted[1]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 2,
        accepted: [
          { clientOperationId: 'op_1', sequence: 1 },
          { clientOperationId: 'op_2', sequence: 2 },
        ],
      },
    });
    expect(controller.getState()).toEqual({
      status: 'idle',
      pendingCount: 0,
      lastKnownSequence: 2,
      lastError: null,
    });

    // Disconnected socket: handoff preserves pending ops without scheduling flush
    socket.connected = false;
    controller.enqueue({
      clientOperationId: 'op_3',
      operation: makeStroke(3),
    });
    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 2,
    });
    expect(controller.getState().status).toBe('disconnected');
    vi.advanceTimersByTime(100);
    expect(socket.emitted).toHaveLength(2);

    // Locked controller: handoff preserves pending ops without scheduling flush
    socket.connected = true;
    controller.markLocked();
    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 2,
    });
    expect(controller.getState().status).toBe('locked');
    vi.advanceTimersByTime(100);
    expect(socket.emitted).toHaveLength(2);

    controller.stop();
  });

  it('M3.7.3c-1: hydrates persisted commands into empty outbox in FIFO order without auto-flushing and handles sequence-independent idempotency', () => {
    const socket = createMockSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 50,
      syncIntervalMs: 10_000,
    });

    // Hydrate into empty outbox preserves persisted FIFO order without auto-flushing
    const batch26 = Array.from({ length: 26 }, (_, i) => ({
      clientOperationId: `bulk_${i}`,
      operation: makeStroke(i),
    }));
    controller.hydratePendingCommands(
      { roomId: 'room_1', roundId: 'round_1' },
      batch26,
    );
    vi.advanceTimersByTime(200);
    expect(socket.emitted).toHaveLength(0);
    expect(controller.getPendingCommands()).toHaveLength(26);
    expect(controller.getPendingCommands()[0]!.clientOperationId).toBe(
      'bulk_0',
    );
    expect(controller.getPendingCommands()[25]!.clientOperationId).toBe(
      'bulk_25',
    );

    // Repeated hydration with same ID + same payload + different sequence is idempotent
    controller.hydratePendingCommands(
      { roomId: 'room_1', roundId: 'round_1' },
      [{ clientOperationId: 'bulk_0', operation: makeStroke(99) }],
    );
    expect(controller.getPendingCommands()).toHaveLength(26);

    // Flush bulk_0..24 and acknowledge them, then verify acknowledged-ID hydration semantics
    expect(controller.flush()).toBe(true);
    socket.emitted[0]!.ack?.({
      ok: true,
      data: {
        lastAcceptedSequence: 24,
        accepted: Array.from({ length: 25 }, (_, i) => ({
          clientOperationId: `bulk_${i}`,
          sequence: i,
        })),
      },
    });
    expect(controller.getPendingCommands()).toHaveLength(1);

    // Hydrating already-acknowledged bulk_0 with identical payload + different sequence is idempotent
    controller.hydratePendingCommands(
      { roomId: 'room_1', roundId: 'round_1' },
      [{ clientOperationId: 'bulk_0', operation: makeStroke(123) }],
    );
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['bulk_25']);

    // Hydrating already-acknowledged bulk_0 with conflicting payload rejects atomically
    expect(() =>
      controller.hydratePendingCommands(
        { roomId: 'room_1', roundId: 'round_1' },
        [{ clientOperationId: 'bulk_0', operation: makeStroke(0, 5) }],
      ),
    ).toThrow(/Conflicting payload/i);
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['bulk_25']);

    controller.stop();
  });

  it('M3.7.3c-1: hydratePendingCommands rejects unrepresented commands when outbox is non-empty, conflicting payloads, wrong round, or stopped controller', () => {
    const socket = createMockSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 50,
    });

    controller.enqueue({
      clientOperationId: 'mem_0',
      operation: makeStroke(0, 2),
    });

    // Already-present ID with different sequence & identical payload is idempotent even when outbox is non-empty
    controller.hydratePendingCommands(
      { roomId: 'room_1', roundId: 'round_1' },
      [{ clientOperationId: 'mem_0', operation: makeStroke(42, 2) }],
    );
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['mem_0']);

    // New unrepresented persisted command into non-empty outbox must reject atomically
    expect(() =>
      controller.hydratePendingCommands(
        { roomId: 'room_1', roundId: 'round_1' },
        [
          { clientOperationId: 'mem_0', operation: makeStroke(0, 2) },
          { clientOperationId: 'idb_1', operation: makeStroke(1, 2) },
        ],
      ),
    ).toThrow(/non-empty outbox/i);

    // Conflicting payload for mem_0 must reject atomically
    expect(() =>
      controller.hydratePendingCommands(
        { roomId: 'room_1', roundId: 'round_1' },
        [{ clientOperationId: 'mem_0', operation: makeStroke(0, 5) }],
      ),
    ).toThrow(/Conflicting payload/i);

    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['mem_0']);

    // Wrong room/round
    expect(() =>
      controller.hydratePendingCommands(
        { roomId: 'room_1', roundId: 'round_other' },
        [{ clientOperationId: 'idb_1', operation: makeStroke(1) }],
      ),
    ).toThrow(/does not match/i);

    // Stopped controller
    controller.stop();
    expect(() =>
      controller.hydratePendingCommands(
        { roomId: 'room_1', roundId: 'round_1' },
        [{ clientOperationId: 'idb_1', operation: makeStroke(1) }],
      ),
    ).toThrow(/stopped/i);
  });

  it('M3.7.3c-1: server-restored acknowledged operations populate canonical payload identity for idempotency and conflict rejection', () => {
    const socket = createMockSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
      batchDelayMs: 50,
    });

    // Server restored srv_0 (never in local outbox) with its canonical operation payload
    controller.applyRestoredSnapshotState({
      roomId: 'room_1',
      roundId: 'round_1',
      lastSequence: 0,
      knownAcceptedOperations: [
        {
          clientOperationId: 'srv_0',
          sequence: 0,
          operation: makeStroke(0, 3),
        },
      ],
    });

    // Identical canonical payload with a different sequence is idempotent
    controller.hydratePendingCommands(
      { roomId: 'room_1', roundId: 'round_1' },
      [
        { clientOperationId: 'srv_0', operation: makeStroke(42, 3) },
        { clientOperationId: 'local_1', operation: makeStroke(1, 4) },
      ],
    );
    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['local_1']);

    // Conflicting payload for server-restored srv_0 rejects atomically without mutating outbox
    expect(() =>
      controller.hydratePendingCommands(
        { roomId: 'room_1', roundId: 'round_1' },
        [
          { clientOperationId: 'local_2', operation: makeStroke(2, 4) },
          { clientOperationId: 'srv_0', operation: makeStroke(0, 5) },
        ],
      ),
    ).toThrow(/Conflicting payload/i);

    expect(
      controller.getPendingCommands().map((c) => c.clientOperationId),
    ).toEqual(['local_1']);

    // Conflicting server-restored payload on subsequent restore also rejects atomically
    expect(() =>
      controller.applyRestoredSnapshotState({
        roomId: 'room_1',
        roundId: 'round_1',
        lastSequence: 1,
        knownAcceptedOperations: [
          {
            clientOperationId: 'srv_0',
            sequence: 0,
            operation: makeStroke(0, 5),
          },
        ],
      }),
    ).toThrow(/Conflicting payload/i);

    controller.stop();
  });
});
