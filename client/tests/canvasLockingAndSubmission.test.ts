import {
  SOCKET_EVENTS,
  type RoundEndedPayload,
  type RoundSubmittedPayload,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasSurface } from '../src/features/drawing/canvas/CanvasSurface.js';
import { DrawingEngine } from '../src/features/drawing/canvas/DrawingEngine.js';
import { bindRoundSubmissionListeners } from '../src/features/drawing/hooks/useDrawingSync.js';
import {
  DrawingSyncController,
  type DrawingSyncSocket,
} from '../src/features/drawing/sync/DrawingSyncController.js';

type Listener = (...args: unknown[]) => void;

function createMockSyncSocket(connected = true) {
  const listeners = new Map<string, Set<Listener>>();
  const emitted: Array<{
    event: string;
    payload: unknown;
    ack?: (response: unknown) => void;
  }> = [];

  const socket: DrawingSyncSocket & {
    trigger: (event: string, payload: unknown) => void;
    emitted: typeof emitted;
    setConnected: (next: boolean) => void;
  } = {
    connected,
    emitted,
    emit(event: string, payload: unknown, ack?: (response: unknown) => void) {
      emitted.push({ event, payload, ack });
      return socket as never;
    },
    on(event: string, fn: Listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set<Listener>();
        listeners.set(event, set);
      }
      set.add(fn);
      return socket as never;
    },
    off(event: string, fn: Listener) {
      listeners.get(event)?.delete(fn);
      return socket as never;
    },
    trigger(event: string, payload: unknown) {
      for (const fn of listeners.get(event) ?? []) {
        fn(payload);
      }
    },
    setConnected(next: boolean) {
      socket.connected = next;
    },
  };

  return socket;
}

function createTestEngine() {
  const createCtx = () => ({
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: vi.fn(() => ({
      width: 1200,
      height: 900,
      data: new Uint8ClampedArray(4),
    })),
    putImageData: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    stroke: vi.fn(),
    fillStyle: '#ffffff',
    strokeStyle: '#242238',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 6,
    lineCap: 'round',
    lineJoin: 'round',
    imageSmoothingEnabled: true,
  });
  const makeCanvas = () => {
    const ctx = createCtx();
    return {
      width: 0,
      height: 0,
      clientWidth: 600,
      clientHeight: 450,
      getContext: vi.fn(() => ctx),
      getBoundingClientRect: vi.fn(() => ({
        left: 0,
        top: 0,
        width: 600,
        height: 450,
      })),
    } as unknown as HTMLCanvasElement;
  };
  vi.stubGlobal('document', { createElement: vi.fn(() => makeCanvas()) });
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  const surface = new CanvasSurface();
  surface.attach(makeCanvas());
  return new DrawingEngine({ surface });
}

describe('M4.5 Client Canvas Locking & Submission', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('locks DrawingEngine against beginStroke, undo, redo, and clear while retaining local operations', () => {
    const engine = createTestEngine();
    expect(engine.isReadOnly()).toBe(false);

    expect(engine.beginStroke(1, 100, 100)).toBe(true);
    expect(engine.extendStroke(1, [{ clientX: 200, clientY: 200 }])).toBe(true);
    expect(engine.endStroke(1)).toBe(true);
    expect(engine.getOperations()).toHaveLength(1);

    // Mid-stroke lock cancels active stroke cleanly
    expect(engine.beginStroke(2, 150, 150)).toBe(true);
    expect(engine.isStrokeActive()).toBe(true);
    engine.setReadOnly(true);
    expect(engine.isReadOnly()).toBe(true);
    expect(engine.isStrokeActive()).toBe(false);

    // Mutations blocked while readOnly
    expect(engine.beginStroke(3, 300, 300)).toBe(false);
    expect(engine.undo()).toBe(false);
    expect(engine.redo()).toBe(false);
    expect(engine.clear()).toBe(false);
    expect(engine.getOperations()).toHaveLength(1);

    // Unlocking restores drawing capability for a new round
    engine.setReadOnly(false);
    expect(engine.beginStroke(4, 300, 300)).toBe(true);
    expect(engine.endStroke(4)).toBe(true);
  });

  it('flushes pending outbox and submits fallback local operations on submitRound(), locking engine and controller on ack', async () => {
    const engine = createTestEngine();
    const socket = createMockSyncSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_1',
    });
    controller.attachEngine(engine);

    expect(engine.beginStroke(1, 50, 50)).toBe(true);
    expect(engine.extendStroke(1, [{ clientX: 100, clientY: 100 }])).toBe(true);
    expect(engine.endStroke(1)).toBe(true);
    expect(controller.getState().pendingCount).toBe(1);

    const submitPromise = controller.submitRound({ engine });
    // Flush emitted DRAWING_BATCH first, and ROUND_SUBMIT includes fallback operations
    const batchEmit = socket.emitted.find(
      (e) => e.event === SOCKET_EVENTS.DRAWING_BATCH,
    );
    const submitEmit = socket.emitted.find(
      (e) => e.event === SOCKET_EVENTS.ROUND_SUBMIT,
    );
    expect(batchEmit).toBeDefined();
    expect(submitEmit).toBeDefined();
    expect(
      (submitEmit!.payload as { operations?: unknown[] }).operations,
    ).toHaveLength(1);

    const ackPayload: RoundSubmittedPayload = {
      roomId: 'room_1',
      roundId: 'round_1',
      guestId: 'guest_1',
      submittedAt: '2026-12-06T12:00:30.000Z',
      allSubmitted: false,
    };
    submitEmit!.ack?.({ ok: true, data: ackPayload });

    const res = await submitPromise;
    expect(res).toEqual(ackPayload);
    expect(controller.getState().status).toBe('locked');
    expect(engine.isReadOnly()).toBe(true);
  });

  it('ignores opponent ROUND_SUBMITTED and stale round events, and locks + auto-submits on ROUND_ENDED timer_expired', async () => {
    const engine = createTestEngine();
    const socket = createMockSyncSocket(true);
    const controller = new DrawingSyncController({
      socket,
      roomId: 'room_1',
      roundId: 'round_2',
    });
    controller.attachEngine(engine);

    const unbind = bindRoundSubmissionListeners({
      socket,
      controller,
      engine,
      guestId: 'guest_1',
      roomId: 'room_1',
      roundId: 'round_2',
    });

    // Stale event from round_1 is ignored
    const staleEnded: RoundEndedPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_1',
      roundNumber: 1,
      reason: 'timer_expired',
      endedAt: '2026-12-06T12:00:00.000Z',
    };
    socket.trigger(SOCKET_EVENTS.ROUND_ENDED, staleEnded);
    expect(engine.isReadOnly()).toBe(false);
    expect(controller.getState().status).toBe('idle');

    // Opponent early submission does NOT lock local canvas
    const opponentSub: RoundSubmittedPayload = {
      roomId: 'room_1',
      roundId: 'round_2',
      guestId: 'guest_2',
      submittedAt: '2026-12-06T12:01:10.000Z',
      allSubmitted: false,
    };
    socket.trigger(SOCKET_EVENTS.ROUND_SUBMITTED, opponentSub);
    expect(engine.isReadOnly()).toBe(false);

    // Draw locally before timer expiry
    expect(engine.beginStroke(1, 20, 20)).toBe(true);
    expect(engine.endStroke(1)).toBe(true);

    // Timer expiry locks canvas and triggers fallback ROUND_SUBMIT
    const roundEnded: RoundEndedPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_2',
      roundNumber: 2,
      reason: 'timer_expired',
      endedAt: '2026-12-06T12:02:00.000Z',
    };
    socket.trigger(SOCKET_EVENTS.ROUND_ENDED, roundEnded);
    expect(engine.isReadOnly()).toBe(true);
    expect(controller.getState().status).toBe('locked');
    expect(
      socket.emitted.some((e) => e.event === SOCKET_EVENTS.ROUND_SUBMIT),
    ).toBe(true);

    unbind();
    controller.destroy();
  });
});
