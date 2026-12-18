import { createContext, useContext } from 'react';
import {
  DEFAULT_APP_PREFERENCES,
  type AppPreferences,
  type TextSizePreference,
  type ThemePreference,
} from './appPreferences';
import type { SoundEffectEvent } from './audioManager';
import type { ResolvedTheme } from './themeManager';

export interface AppPreferencesContextValue {
  readonly preferences: AppPreferences;
  readonly resolvedTheme: ResolvedTheme;
  readonly setTheme: (theme: ThemePreference) => void;
  readonly setTextSize: (textSize: TextSizePreference) => void;
  readonly setMusicMuted: (muted: boolean) => void;
  readonly setMusicVolume: (volume: number) => void;
  readonly setSfxMuted: (muted: boolean) => void;
  readonly setSfxVolume: (volume: number) => void;
  readonly playSfx: (
    event: SoundEffectEvent,
    dedupeKey?: string,
  ) => Promise<boolean>;
}

const noopPlaySfx = async () => false;

export const AppPreferencesContext = createContext<AppPreferencesContextValue>({
  preferences: DEFAULT_APP_PREFERENCES,
  resolvedTheme: 'dark',
  setTheme: () => undefined,
  setTextSize: () => undefined,
  setMusicMuted: () => undefined,
  setMusicVolume: () => undefined,
  setSfxMuted: () => undefined,
  setSfxVolume: () => undefined,
  playSfx: noopPlaySfx,
});

export function useAppPreferences(): AppPreferencesContextValue {
  return useContext(AppPreferencesContext);
}
