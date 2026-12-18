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

  it('reconciles ROUND_SUBMITTED before delayed ack without false timeout error', async () => {
    vi.useFakeTimers();
    try {
      const engine = createTestEngine();
      const socket = createMockSyncSocket(true);
      const controller = new DrawingSyncController({
        socket,
        roomId: 'room_1',
        roundId: 'round_3',
        ackTimeoutMs: 50,
      });
      controller.attachEngine(engine);

      const unbind = bindRoundSubmissionListeners({
        socket,
        controller,
        engine,
        guestId: 'guest_2',
        roomId: 'room_1',
        roundId: 'round_3',
      });

      const submitPromise = controller.submitRound({ engine });
      const submitEmit = socket.emitted.find(
        (e) => e.event === SOCKET_EVENTS.ROUND_SUBMIT,
      );
      expect(submitEmit).toBeDefined();

      // Server broadcasts ROUND_SUBMITTED for guest_2 before ack arrives
      const confirmedPayload: RoundSubmittedPayload = {
        roomId: 'room_1',
        roundId: 'round_3',
        guestId: 'guest_2',
        submittedAt: '2026-12-06T12:03:00.000Z',
        allSubmitted: true,
      };
      socket.trigger(SOCKET_EVENTS.ROUND_SUBMITTED, confirmedPayload);

      // Advance past ackTimeoutMs; promise already resolved cleanly
      await vi.advanceTimersByTimeAsync(100);
      await expect(submitPromise).resolves.toEqual(confirmedPayload);
      expect(controller.isSubmissionConfirmed()).toBe(true);

      // Duplicate ROUND_SUBMITTED and delayed ack are safe no-ops
      socket.trigger(SOCKET_EVENTS.ROUND_SUBMITTED, confirmedPayload);
      submitEmit!.ack?.({ ok: true, data: confirmedPayload });
      expect(controller.isSubmissionConfirmed()).toBe(true);

      unbind();
      controller.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconciles ambiguous ack timeout via reconcileSubmission and never infers acceptance from ROUND_ENDED lock alone', async () => {
    vi.useFakeTimers();
    try {
      const engine = createTestEngine();
      const socket = createMockSyncSocket(true);
      const controller = new DrawingSyncController({
        socket,
        roomId: 'room_1',
        roundId: 'round_4',
        ackTimeoutMs: 50,
      });
      controller.attachEngine(engine);

      const unbind = bindRoundSubmissionListeners({
        socket,
        controller,
        engine,
        guestId: 'guest_2',
        roomId: 'room_1',
        roundId: 'round_4',
      });

      // ROUND_ENDED locks canvas, but does NOT confirm submission
      socket.trigger(SOCKET_EVENTS.ROUND_ENDED, {
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_4',
        roundNumber: 4,
        reason: 'all_submitted',
        endedAt: '2026-12-06T12:04:00.000Z',
      } satisfies RoundEndedPayload);
      expect(controller.getState().status).toBe('locked');
      expect(controller.isSubmissionConfirmed()).toBe(false);

      const reconciledPayload: RoundSubmittedPayload = {
        roomId: 'room_1',
        roundId: 'round_4',
        guestId: 'guest_2',
        submittedAt: '2026-12-06T12:04:01.000Z',
        allSubmitted: true,
      };
      const reconcileSpy = vi.fn(async () => reconciledPayload);

      const submitPromise = controller.submitRound({
        engine,
        reconcileSubmission: reconcileSpy,
      });

      await vi.advanceTimersByTimeAsync(60);
      await expect(submitPromise).resolves.toEqual(reconciledPayload);
      expect(reconcileSpy).toHaveBeenCalledWith('room_1', 'round_4');
      expect(controller.isSubmissionConfirmed()).toBe(true);

      unbind();
      controller.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects genuine server rejections and reports disconnected/pending outcomes accurately without false timeout wording', async () => {
    vi.useFakeTimers();
    try {
      const engine = createTestEngine();
      const socket = createMockSyncSocket(true);
      const controller = new DrawingSyncController({
        socket,
        roomId: 'room_1',
        roundId: 'round_5',
        ackTimeoutMs: 50,
      });

      // 1. Genuine server rejection
      const rejectedPromise = controller.submitRound({ engine });
      const firstEmit = socket.emitted.find(
        (e) => e.event === SOCKET_EVENTS.ROUND_SUBMIT,
      );
      firstEmit!.ack?.({
        ok: false,
        error: { code: 'CONFLICT', message: 'Round has already closed.' },
      });
      await expect(rejectedPromise).rejects.toThrow(
        'Round has already closed.',
      );
      expect(controller.isSubmissionConfirmed()).toBe(false);

      // 2. Unconfirmed timeout while disconnected
      const pendingPromise = controller.submitRound({
        engine,
        reconcileSubmission: async () => null,
      });
      socket.connected = false;
      const rejectionCheck = expect(pendingPromise).rejects.toThrow(
        'Connection lost while submitting. Reconnecting will restore your round state.',
      );
      await vi.advanceTimersByTimeAsync(60);
      await rejectionCheck;

      controller.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels pending submitRound timeout on stop() and setRoundContext() without settling, and rejects malformed ack safely', async () => {
    vi.useFakeTimers();
    try {
      const engine = createTestEngine();
      const socket = createMockSyncSocket(true);
      const controller = new DrawingSyncController({
        socket,
        roomId: 'room_1',
        roundId: 'round_6',
        ackTimeoutMs: 50,
      });

      // 1. Malformed ok:true ack data rejects cleanly instead of throwing uncaught
      const malformedPromise = controller.submitRound({ engine });
      const malformedEmit = socket.emitted.find(
        (e) => e.event === SOCKET_EVENTS.ROUND_SUBMIT,
      );
      malformedEmit!.ack?.({ ok: true, data: { bad: true } as never });
      await expect(malformedPromise).rejects.toThrow(
        'Malformed round:submit acknowledgement.',
      );

      // 2. Switching round context cancels pending timer without settling
      let settledOnSwitch = false;
      const switchedPromise = controller.submitRound({ engine });
      void switchedPromise.then(
        () => {
          settledOnSwitch = true;
        },
        () => {
          settledOnSwitch = true;
        },
      );
      controller.setRoundContext({ roomId: 'room_1', roundId: 'round_7' });
      await vi.advanceTimersByTimeAsync(100);
      expect(settledOnSwitch).toBe(false);
      expect(
        controller.isSubmissionConfirmed({
          roomId: 'room_1',
          roundId: 'round_6',
        }),
      ).toBe(false);

      // 3. stop() cancels pending timer without settling
      let settledOnStop = false;
      const stoppedPromise = controller.submitRound({ engine });
      void stoppedPromise.then(
        () => {
          settledOnStop = true;
        },
        () => {
          settledOnStop = true;
        },
      );
      controller.stop();
      await vi.advanceTimersByTimeAsync(100);
      expect(settledOnStop).toBe(false);
      expect(controller.isSubmissionConfirmed()).toBe(false);

      controller.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});
