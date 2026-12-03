import { ROOM_CODE_LENGTH } from '@draw-battle/shared';

export function normalizeRoomCodeInput(raw: string): string {
  return raw.toUpperCase().replace(/\s+/g, '').slice(0, ROOM_CODE_LENGTH);
}

export function extractInviteCode(search: string): string {
  const params = new URLSearchParams(search);
  const raw = params.get('code');
  if (!raw) {
    return '';
  }
  return normalizeRoomCodeInput(raw);
}

export function buildInviteLink(origin: string, code: string): string {
  const normalized = normalizeRoomCodeInput(code);
  return `${origin}/?code=${encodeURIComponent(normalized)}`;
}

export function formatRemainingSeconds(
  expiresAtIso: string,
  nowMs: number = Date.now(),
): number {
  const targetMs = Date.parse(expiresAtIso);
  if (Number.isNaN(targetMs)) {
    return 0;
  }
  return Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
}
