import {
  SOCKET_EVENTS,
  type GameCountdownPayload,
  type GameStartedPayload,
  type MatchResultPayload,
} from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  bindMatchProgressionListeners,
  MatchProgressionCoordinator,
  type MatchProgressionTransport,
} from '../src/features/drawing/hooks/useMatchProgression.js';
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

describe('M4.8 Client MatchProgressionCoordinator', () => {
  it('tracks countdown -> Sudden Death round -> match completion, ignores stale events, and restores on reconnect', async () => {
    const matchResult: MatchResultPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      status: 'MATCH_COMPLETED',
      winnerGuestId: 'guest_1',
      players: [
        { guestId: 'guest_1', totalScore: 310 },
        { guestId: 'guest_2', totalScore: 280 },
      ],
      regularRoundsCompleted: 3,
      suddenDeathRoundsPlayed: 1,
      completedAt: '2026-12-06T12:05:00.000Z',
    };

    const transport: MatchProgressionTransport = {
      fetchMatchResult: vi.fn(async () => matchResult),
    };

    const coordinator = new MatchProgressionCoordinator(transport);
    coordinator.setScope('room_1', 'match_1');

    const socket = createMockSocket();
    const unbind = bindMatchProgressionListeners({ socket, coordinator });

    const countdown: GameCountdownPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      secondsRemaining: 5,
      endsAt: '2026-12-06T12:04:00.000Z',
      cancelled: false,
    };
    socket.trigger(SOCKET_EVENTS.GAME_COUNTDOWN, countdown);
    expect(coordinator.getState().phase).toBe('countdown');

    const sdRound: GameStartedPayload = {
      roomId: 'room_1',
      matchId: 'match_1',
      roundId: 'round_4',
      roundNumber: 4,
      totalRegularRounds: 3,
      isSuddenDeath: true,
      targetWord: 'telescope',
      startedAt: '2026-12-06T12:04:00.000Z',
      endsAt: '2026-12-06T12:05:00.000Z',
    };
    socket.trigger(SOCKET_EVENTS.GAME_STARTED, sdRound);
    expect(coordinator.getState().phase).toBe('round_active');
    expect(coordinator.getState().currentRound?.isSuddenDeath).toBe(true);

    // Stale roundNumber (3 <= 4) and wrong matchId are ignored
    socket.trigger(SOCKET_EVENTS.GAME_STARTED, {
      ...sdRound,
      roundId: 'round_3',
      roundNumber: 3,
    });
    socket.trigger(SOCKET_EVENTS.MATCH_RESULT, {
      ...matchResult,
      matchId: 'match_other',
    });
    expect(coordinator.getState().phase).toBe('round_active');

    // Valid match completion
    const listenerSpy = vi.fn();
    coordinator.subscribe(listenerSpy);
    socket.trigger(SOCKET_EVENTS.MATCH_RESULT, matchResult);
    expect(coordinator.getState().phase).toBe('match_completed');
    expect(coordinator.getState().matchResult).toEqual(matchResult);
    expect(listenerSpy).toHaveBeenCalledTimes(1);

    // Duplicate match completion is deduplicated
    socket.trigger(SOCKET_EVENTS.MATCH_RESULT, matchResult);
    expect(listenerSpy).toHaveBeenCalledTimes(1);

    // Reconnect restore
    coordinator.setScope('room_1', 'match_2');
    coordinator.setScope('room_1', 'match_1');
    const restored = await coordinator.restoreMatchResult();
    expect(restored).toBe(true);
    expect(coordinator.getState().phase).toBe('match_completed');
    expect(coordinator.getState().matchResult).toEqual(matchResult);

    unbind();
    coordinator.destroy();
  });
});
