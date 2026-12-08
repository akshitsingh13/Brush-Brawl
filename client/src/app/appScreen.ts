import type { GuestIdentity, RoomState } from '@draw-battle/shared';

export type AppScreen =
  'RESTORING' | 'HOME' | 'ROOM_ENTRY' | 'LOBBY' | 'ACTIVE_MATCH';

export function resolveAppScreen(params: {
  readonly isRestoring: boolean;
  readonly guest: GuestIdentity | null;
  readonly room: RoomState | null;
}): AppScreen {
  if (params.isRestoring) {
    return 'RESTORING';
  }
  if (!params.guest) {
    return 'HOME';
  }
  if (!params.room) {
    return 'ROOM_ENTRY';
  }
  if (params.room.status === 'LOBBY' || params.room.status === 'COUNTDOWN') {
    return 'LOBBY';
  }
  return 'ACTIVE_MATCH';
}
