import type { GuestIdentity, RoomState } from '@draw-battle/shared';
import { describe, expect, it } from 'vitest';
import { resolveAppScreen } from '../src/app/appScreen.js';

const GUEST: GuestIdentity = {
  guestId: 'guest_1',
  username: 'Host',
  avatar: 'brush',
};

function makeRoom(status: RoomState['status']): RoomState {
  return {
    id: 'room_1',
    code: 'ABC234',
    status,
    settings: {
      difficulty: 'medium',
      rounds: 3,
      roundDurationSeconds: 60,
    },
    players: [
      {
        guestId: 'guest_1',
        username: 'Host',
        avatar: 'brush',
        isHost: true,
        isReady: true,
        connectionStatus: 'connected',
      },
    ],
    hostId: 'guest_1',
    joinOpen: true,
  };
}

describe('resolveAppScreen', () => {
  it('routes fresh visitor to HOME and never to ACTIVE_MATCH', () => {
    expect(
      resolveAppScreen({ isRestoring: false, guest: null, room: null }),
    ).toBe('HOME');
    expect(
      resolveAppScreen({
        isRestoring: false,
        guest: null,
        room: makeRoom('ROUND_ACTIVE'),
      }),
    ).toBe('HOME');
  });

  it('routes authenticated guest without room to ROOM_ENTRY', () => {
    expect(
      resolveAppScreen({ isRestoring: false, guest: GUEST, room: null }),
    ).toBe('ROOM_ENTRY');
  });

  it('routes LOBBY and COUNTDOWN to LOBBY', () => {
    expect(
      resolveAppScreen({
        isRestoring: false,
        guest: GUEST,
        room: makeRoom('LOBBY'),
      }),
    ).toBe('LOBBY');
    expect(
      resolveAppScreen({
        isRestoring: false,
        guest: GUEST,
        room: makeRoom('COUNTDOWN'),
      }),
    ).toBe('LOBBY');
  });

  it('routes ROUND_ACTIVE, SUDDEN_DEATH, EVALUATING, ROUND_RESULT, and terminal match states to ACTIVE_MATCH', () => {
    for (const status of [
      'ROUND_ACTIVE',
      'SUDDEN_DEATH',
      'EVALUATING',
      'ROUND_RESULT',
      'MATCH_COMPLETED',
      'INTERRUPTED',
    ] as const) {
      expect(
        resolveAppScreen({
          isRestoring: false,
          guest: GUEST,
          room: makeRoom(status),
        }),
      ).toBe('ACTIVE_MATCH');
    }
  });
});
