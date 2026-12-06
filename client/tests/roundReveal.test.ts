import {
  SOCKET_EVENTS,
  type DrawingOperation,
  type RevealedDrawingArtifactResponse,
  type RoundRevealPayload,
} from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  bindRoundRevealListener,
  RoundRevealCoordinator,
  type RoundRevealTransport,
} from '../src/features/drawing/hooks/useRoundReveal.js';
import type { DrawingSyncSocket } from '../src/features/drawing/sync/DrawingSyncController.js';

type Listener = (...args: unknown[]) => void;

function createMockSocket() {
  const listeners = new Map<string, Set<Listener>>();
  const socket: DrawingSyncSocket & {
    trigger: (event: string, payload: unknown) => void;
  } = {
    connected: true,
    emit: vi.fn() as never,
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
  };
  return socket;
}

const SAMPLE_OP: DrawingOperation = {
  type: 'stroke',
  sequence: 0,
  tool: 'brush',
  color: '#242238',
  size: 6,
  opacity: 100,
  points: [
    { x: 0.1, y: 0.1 },
    { x: 0.8, y: 0.8 },
  ],
};

function makeRevealPayload(
  overrides?: Partial<RoundRevealPayload>,
): RoundRevealPayload {
  return {
    roomId: 'room_1',
    matchId: 'match_1',
    roundId: 'round_2',
    roundNumber: 2,
    isSuddenDeath: false,
    targetWord: 'mountain',
    revealedAt: '2026-12-06T12:01:00.000Z',
    drawings: [
      {
        guestId: 'guest_1',
        submissionId: 'sub_1',
        isBlank: false,
        artifactRef: 'sub_1',
        submittedAt: '2026-12-06T12:00:50.000Z',
      },
      {
        guestId: 'guest_2',
        submissionId: 'sub_2',
        isBlank: true,
        artifactRef: null,
        submittedAt: '2026-12-06T12:00:55.000Z',
      },
    ],
    ...overrides,
  };
}

describe('M4.6 Client RoundRevealCoordinator', () => {
  it('loads both drawings together, deduplicates duplicate reveals, and ignores stale round events', async () => {
    const artifact: RevealedDrawingArtifactResponse = {
      roomId: 'room_1',
      roundId: 'round_2',
      submissionId: 'sub_1',
      guestId: 'guest_1',
      isBlank: false,
      operations: [SAMPLE_OP],
    };

    const transport: RoundRevealTransport = {
      fetchRevealedRound: vi.fn(async () => null),
      fetchRevealedArtifact: vi.fn(async () => artifact),
    };

    const coordinator = new RoundRevealCoordinator(transport);
    coordinator.setScope('room_1', 'round_2');

    const socket = createMockSocket();
    const unbind = bindRoundRevealListener({ socket, coordinator });

    // Stale event from round_1 is ignored
    socket.trigger(
      SOCKET_EVENTS.ROUND_REVEAL,
      makeRevealPayload({ roundId: 'round_1', roundNumber: 1 }),
    );
    expect(coordinator.getState().status).toBe('idle');

    // Valid reveal transitions loading -> ready with both submissions populated
    const validReveal = makeRevealPayload();
    await coordinator.handleRevealEvent(validReveal);
    expect(coordinator.getState().status).toBe('ready');
    expect(coordinator.getState().artifactsBySubmissionId['sub_1']).toEqual(
      artifact,
    );
    expect(
      coordinator.getState().artifactsBySubmissionId['sub_2'],
    ).toMatchObject({
      guestId: 'guest_2',
      isBlank: true,
      operations: [],
    });

    // Duplicate reveal event is deduplicated
    await coordinator.handleRevealEvent(validReveal);
    expect(transport.fetchRevealedArtifact).toHaveBeenCalledTimes(1);

    unbind();
    coordinator.destroy();
  });

  it('prevents partial reveal on artifact retrieval error and supports reconnect restoreReveal()', async () => {
    let shouldFail = true;
    const artifact: RevealedDrawingArtifactResponse = {
      roomId: 'room_1',
      roundId: 'round_2',
      submissionId: 'sub_1',
      guestId: 'guest_1',
      isBlank: false,
      operations: [SAMPLE_OP],
    };

    const revealPayload = makeRevealPayload();
    const transport: RoundRevealTransport = {
      fetchRevealedRound: vi.fn(async () => revealPayload),
      fetchRevealedArtifact: vi.fn(async () => {
        if (shouldFail) {
          throw new Error('Network retrieval error');
        }
        return artifact;
      }),
    };

    const coordinator = new RoundRevealCoordinator(transport);
    coordinator.setScope('room_1', 'round_2');

    await coordinator.handleRevealEvent(revealPayload);
    expect(coordinator.getState().status).toBe('error');
    expect(coordinator.getState().artifactsBySubmissionId).toEqual({});
    expect(coordinator.getState().error).toMatch(/Network retrieval error/);

    // Reconnect restore succeeds once transport recovers
    shouldFail = false;
    const restored = await coordinator.restoreReveal();
    expect(restored).toBe(true);
    expect(coordinator.getState().status).toBe('ready');
    expect(coordinator.getState().artifactsBySubmissionId['sub_1']).toEqual(
      artifact,
    );

    // Changing scope resets reveal state for the next round
    coordinator.setScope('room_1', 'round_3');
    expect(coordinator.getState().status).toBe('idle');
    expect(coordinator.getState().reveal).toBeNull();
  });
});
