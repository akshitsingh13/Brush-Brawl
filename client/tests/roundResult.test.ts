import { SOCKET_EVENTS, type RoundResultPayload } from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  bindRoundResultListener,
  RoundResultCoordinator,
  type RoundResultTransport,
} from '../src/features/drawing/hooks/useRoundResult.js';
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

function makeResultPayload(
  overrides?: Partial<RoundResultPayload>,
): RoundResultPayload {
  return {
    roomId: 'room_1',
    matchId: 'match_1',
    roundId: 'round_2',
    roundNumber: 2,
    isSuddenDeath: false,
    targetWord: 'mountain',
    nextMatchStatus: 'ROUND_RESULT',
    evaluatedAt: '2026-12-06T12:01:05.000Z',
    results: [
      {
        guestId: 'guest_1',
        roundScore: 88,
        cumulativeScore: 150,
        isBlank: false,
        imageUrl: null,
      },
      {
        guestId: 'guest_2',
        roundScore: 62,
        cumulativeScore: 112,
        isBlank: false,
        imageUrl: null,
      },
    ],
    ...overrides,
  };
}

describe('M4.7 Client RoundResultCoordinator', () => {
  it('applies authoritative round results, ignores stale events, deduplicates repeats, and restores on reconnect', async () => {
    const validPayload = makeResultPayload();
    const transport: RoundResultTransport = {
      fetchRoundResult: vi.fn(async () => validPayload),
    };

    const coordinator = new RoundResultCoordinator(transport);
    coordinator.setScope('room_1', 'round_2');

    const listenerSpy = vi.fn();
    coordinator.subscribe(listenerSpy);

    const socket = createMockSocket();
    const unbind = bindRoundResultListener({ socket, coordinator });

    // Stale result from round_1 is ignored
    socket.trigger(
      SOCKET_EVENTS.ROUND_RESULT,
      makeResultPayload({ roundId: 'round_1', roundNumber: 1 }),
    );
    expect(coordinator.getState().status).toBe('idle');
    expect(listenerSpy).not.toHaveBeenCalled();

    // Valid result updates state with authoritative totals
    socket.trigger(SOCKET_EVENTS.ROUND_RESULT, validPayload);
    expect(coordinator.getState().status).toBe('ready');
    expect(coordinator.getState().result).toEqual(validPayload);
    expect(listenerSpy).toHaveBeenCalledTimes(1);

    // Duplicate delivery is deduplicated
    socket.trigger(SOCKET_EVENTS.ROUND_RESULT, validPayload);
    expect(listenerSpy).toHaveBeenCalledTimes(1);

    // Changing scope resets state and reconnect restoreResult() restores it
    coordinator.setScope('room_1', 'round_3');
    expect(coordinator.getState().status).toBe('idle');
    coordinator.setScope('room_1', 'round_2');
    const restored = await coordinator.restoreResult();
    expect(restored).toBe(true);
    expect(coordinator.getState().status).toBe('ready');
    expect(coordinator.getState().result).toEqual(validPayload);

    unbind();
    coordinator.destroy();
  });
});
