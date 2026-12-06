import type { MatchRecoveryResponse } from '@draw-battle/shared';
import { describe, expect, it, vi } from 'vitest';
import { MatchProgressionCoordinator } from '../src/features/drawing/hooks/useMatchProgression.js';
import {
  MatchRecoveryCoordinator,
  type ClientMatchRecoveryTransport,
} from '../src/features/drawing/hooks/useMatchRecovery.js';
import { RoundResultCoordinator } from '../src/features/drawing/hooks/useRoundResult.js';
import { RoundRevealCoordinator } from '../src/features/drawing/hooks/useRoundReveal.js';

describe('M4.9 Client MatchRecoveryCoordinator', () => {
  it('restores active round, original deadline, submission lock, and opponent disconnect presence on refresh/reconnect', async () => {
    const recoverySnapshot: MatchRecoveryResponse = {
      room: {
        id: 'room_1',
        code: 'REC234',
        status: 'ROUND_ACTIVE',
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
          {
            guestId: 'guest_2',
            username: 'Guest',
            avatar: 'pencil',
            isHost: false,
            isReady: true,
            connectionStatus: 'disconnected',
          },
        ],
        hostId: 'guest_1',
        joinOpen: false,
      },
      match: {
        matchId: 'match_1',
        status: 'ROUND_ACTIVE',
        currentRoundNumber: 2,
        totalRegularRounds: 3,
        playerOneGuestId: 'guest_1',
        playerTwoGuestId: 'guest_2',
        playerOneScore: 80,
        playerTwoScore: 65,
        winnerGuestId: null,
        completedAt: null,
      },
      countdown: null,
      activeRound: {
        roundId: 'round_2',
        roundNumber: 2,
        isSuddenDeath: false,
        targetWord: 'telescope',
        startedAt: '2026-12-06T12:00:00.000Z',
        endsAt: '2026-12-06T12:01:00.000Z',
        hasSubmitted: true,
      },
      reveal: null,
      roundResult: null,
      matchResult: null,
    };

    const transport: ClientMatchRecoveryTransport = {
      fetchMatchRecovery: vi.fn(async () => recoverySnapshot),
    };

    const recovery = new MatchRecoveryCoordinator(transport);
    const progression = new MatchProgressionCoordinator();
    const reveal = new RoundRevealCoordinator();
    const roundResult = new RoundResultCoordinator();
    const onSubmitted = vi.fn();

    recovery.setScope('room_1', 'guest_1');
    await recovery.recover({
      progression,
      reveal,
      roundResult,
      onRoundSubmittedRestore: onSubmitted,
    });

    expect(recovery.getState().status).toBe('ready');
    expect(recovery.getState().opponentDisconnected).toBe(true);
    expect(recovery.getState().isInterrupted).toBe(false);
    expect(progression.getState().phase).toBe('round_active');
    expect(progression.getState().currentRound?.endsAt).toBe(
      '2026-12-06T12:01:00.000Z',
    );
    expect(onSubmitted).toHaveBeenCalledWith(true);

    // Opponent reconnects via ROOM_UPDATED
    recovery.syncRoomPresence({
      ...recoverySnapshot.room,
      players: recoverySnapshot.room.players.map((p) => ({
        ...p,
        connectionStatus: 'connected',
      })),
    });
    expect(recovery.getState().opponentDisconnected).toBe(false);

    recovery.destroy();
    progression.destroy();
    reveal.destroy();
    roundResult.destroy();
  });
});
