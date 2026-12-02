import {
  avatarSchema,
  createGuestRequestSchema,
  usernameSchema,
  type Avatar,
  type CreateGuestRequest,
} from '@draw-battle/shared';

export const GUEST_PREFERENCES_STORAGE_KEY = 'draw-battle:guest-preferences';

export interface GuestPreferences {
  username?: string;
  avatar?: Avatar;
}

function getSafeStorage(storage?: Storage): Storage | null {
  if (storage) {
    return storage;
  }

  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads saved username and avatar preferences from localStorage safely.
 * Never reads or stores session tokens.
 */
export function readGuestPreferences(storage?: Storage): GuestPreferences {
  const target = getSafeStorage(storage);
  if (!target) {
    return {};
  }

  try {
    const raw = target.getItem(GUEST_PREFERENCES_STORAGE_KEY);
    if (!raw) {
      return {};
    }

    const parsedJson: unknown = JSON.parse(raw);
    if (
      typeof parsedJson !== 'object' ||
      parsedJson === null ||
      Array.isArray(parsedJson)
    ) {
      return {};
    }

    const candidate = parsedJson as Record<string, unknown>;
    const preferences: GuestPreferences = {};

    const usernameResult = usernameSchema.safeParse(candidate.username);
    if (usernameResult.success) {
      preferences.username = usernameResult.data;
    }

    const avatarResult = avatarSchema.safeParse(candidate.avatar);
    if (avatarResult.success) {
      preferences.avatar = avatarResult.data;
    }

    return preferences;
  } catch {
    return {};
  }
}

/**
 * Persists only { username, avatar } in localStorage. Never stores session tokens.
 */
export function writeGuestPreferences(
  preferences: CreateGuestRequest,
  storage?: Storage,
): void {
  const target = getSafeStorage(storage);
  if (!target) {
    return;
  }

  const validated = createGuestRequestSchema.safeParse(preferences);
  if (!validated.success) {
    return;
  }

  try {
    target.setItem(
      GUEST_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        username: validated.data.username,
        avatar: validated.data.avatar,
      }),
    );
  } catch {
    // Ignore unavailable or quota-exceeded browser storage.
  }
}

export function clearGuestPreferences(storage?: Storage): void {
  const target = getSafeStorage(storage);
  if (!target) {
    return;
  }

  try {
    target.removeItem(GUEST_PREFERENCES_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors.
  }
}
