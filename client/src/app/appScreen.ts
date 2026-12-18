import type {
  GameCountdownPayload,
  GuestIdentity,
  RoomState,
} from '@draw-battle/shared';

export type AppScreen =
  'RESTORING' | 'HOME' | 'ROOM_ENTRY' | 'LOBBY' | 'ACTIVE_MATCH';

export function resolveAppScreen(params: {
  readonly isRestoring: boolean;
  readonly guest: GuestIdentity | null;
  readonly room: RoomState | null;
  readonly countdown?: GameCountdownPayload | null;
  readonly hasSavedGuestPreferences?: boolean;
}): AppScreen {
  if (params.isRestoring) {
    if (params.hasSavedGuestPreferences === false) {
      return 'HOME';
    }
    return 'RESTORING';
  }
  if (!params.guest) {
    return 'HOME';
  }
  if (!params.room) {
    return 'ROOM_ENTRY';
  }
  if (params.room.status === 'LOBBY') {
    return 'LOBBY';
  }
  if (params.room.status === 'COUNTDOWN') {
    const isBetweenRoundCountdown =
      (params.room.currentRoundNumber ?? 0) >= 1 ||
      Boolean(
        params.countdown &&
        !params.countdown.cancelled &&
        (params.countdown.nextRoundNumber ?? 1) >= 2,
      );
    return isBetweenRoundCountdown ? 'ACTIVE_MATCH' : 'LOBBY';
  }
  return 'ACTIVE_MATCH';
}
