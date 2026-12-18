import { z } from 'zod';

export const APP_PREFERENCES_STORAGE_KEY = 'draw-battle:app-preferences';

export const themePreferenceSchema = z.enum(['system', 'light', 'dark']);
export type ThemePreference = z.infer<typeof themePreferenceSchema>;

export const textSizePreferenceSchema = z.enum(['small', 'default', 'large']);
export type TextSizePreference = z.infer<typeof textSizePreferenceSchema>;

export const appPreferencesSchema = z.object({
  theme: themePreferenceSchema,
  textSize: textSizePreferenceSchema,
  musicMuted: z.boolean(),
  musicVolume: z.number().min(0).max(1),
  sfxMuted: z.boolean(),
  sfxVolume: z.number().min(0).max(1),
});

export type AppPreferences = z.infer<typeof appPreferencesSchema>;

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  theme: 'system',
  textSize: 'default',
  musicMuted: false,
  musicVolume: 0.35,
  sfxMuted: false,
  sfxVolume: 0.65,
};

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

function clampVolume(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(1, Math.max(0, value));
}

/**
 * Reads and validates device-local appearance and audio preferences.
 * Falls back field-by-field to sensible defaults on invalid or unavailable storage.
 */
export function readAppPreferences(storage?: Storage): AppPreferences {
  const target = getSafeStorage(storage);
  if (!target) {
    return { ...DEFAULT_APP_PREFERENCES };
  }

  try {
    const raw = target.getItem(APP_PREFERENCES_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_APP_PREFERENCES };
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return { ...DEFAULT_APP_PREFERENCES };
    }

    const candidate = parsed as Record<string, unknown>;
    const themeResult = themePreferenceSchema.safeParse(candidate.theme);
    const textSizeResult = textSizePreferenceSchema.safeParse(
      candidate.textSize,
    );

    return {
      theme: themeResult.success
        ? themeResult.data
        : DEFAULT_APP_PREFERENCES.theme,
      textSize: textSizeResult.success
        ? textSizeResult.data
        : DEFAULT_APP_PREFERENCES.textSize,
      musicMuted:
        typeof candidate.musicMuted === 'boolean'
          ? candidate.musicMuted
          : DEFAULT_APP_PREFERENCES.musicMuted,
      musicVolume: clampVolume(
        candidate.musicVolume,
        DEFAULT_APP_PREFERENCES.musicVolume,
      ),
      sfxMuted:
        typeof candidate.sfxMuted === 'boolean'
          ? candidate.sfxMuted
          : DEFAULT_APP_PREFERENCES.sfxMuted,
      sfxVolume: clampVolume(
        candidate.sfxVolume,
        DEFAULT_APP_PREFERENCES.sfxVolume,
      ),
    };
  } catch {
    return { ...DEFAULT_APP_PREFERENCES };
  }
}

/**
 * Persists validated device-local preferences. Ignores unavailable or full storage.
 */
export function writeAppPreferences(
  preferences: AppPreferences,
  storage?: Storage,
): AppPreferences {
  const normalized: AppPreferences = {
    theme: themePreferenceSchema.safeParse(preferences.theme).success
      ? preferences.theme
      : DEFAULT_APP_PREFERENCES.theme,
    textSize: textSizePreferenceSchema.safeParse(preferences.textSize).success
      ? preferences.textSize
      : DEFAULT_APP_PREFERENCES.textSize,
    musicMuted: Boolean(preferences.musicMuted),
    musicVolume: clampVolume(
      preferences.musicVolume,
      DEFAULT_APP_PREFERENCES.musicVolume,
    ),
    sfxMuted: Boolean(preferences.sfxMuted),
    sfxVolume: clampVolume(
      preferences.sfxVolume,
      DEFAULT_APP_PREFERENCES.sfxVolume,
    ),
  };

  const target = getSafeStorage(storage);
  if (!target) {
    return normalized;
  }

  try {
    target.setItem(APP_PREFERENCES_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore unavailable or quota-exceeded browser storage.
  }
  return normalized;
}
