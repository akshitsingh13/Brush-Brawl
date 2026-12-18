import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  readAppPreferences,
  writeAppPreferences,
  type AppPreferences,
  type TextSizePreference,
  type ThemePreference,
} from './appPreferences';
import {
  AppPreferencesContext,
  type AppPreferencesContextValue,
} from './appPreferencesContext';
import { defaultAudioManager, type SoundEffectEvent } from './audioManager';
import {
  applyResolvedTheme,
  applyTextSizePreference,
  getSystemResolvedTheme,
  resolveEffectiveTheme,
  subscribeSystemThemeChanges,
  type ResolvedTheme,
} from './themeManager';

export function AppPreferencesProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [preferences, setPreferences] = useState<AppPreferences>(() =>
    readAppPreferences(),
  );
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() =>
    getSystemResolvedTheme(),
  );

  const resolvedTheme = resolveEffectiveTheme(preferences.theme, systemTheme);

  useEffect(() => {
    applyResolvedTheme(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    applyTextSizePreference(preferences.textSize);
  }, [preferences.textSize]);

  useEffect(() => {
    if (preferences.theme === 'system') {
      setSystemTheme(getSystemResolvedTheme());
    }
    return subscribeSystemThemeChanges(preferences.theme, setSystemTheme);
  }, [preferences.theme]);

  useEffect(() => {
    defaultAudioManager.setPreferences(preferences);
  }, [preferences]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleGesture = () => {
      void defaultAudioManager.unlockFromGesture();
    };
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('keydown', handleGesture);
    };
  }, []);

  const updatePreferences = useCallback(
    (updater: (prev: AppPreferences) => AppPreferences) => {
      setPreferences((prev) => writeAppPreferences(updater(prev)));
    },
    [],
  );

  const setTheme = useCallback(
    (theme: ThemePreference) => {
      updatePreferences((prev) => ({ ...prev, theme }));
    },
    [updatePreferences],
  );

  const setTextSize = useCallback(
    (textSize: TextSizePreference) => {
      updatePreferences((prev) => ({ ...prev, textSize }));
    },
    [updatePreferences],
  );

  const setMusicMuted = useCallback(
    (musicMuted: boolean) => {
      void defaultAudioManager.unlockFromGesture();
      updatePreferences((prev) => ({ ...prev, musicMuted }));
    },
    [updatePreferences],
  );

  const setMusicVolume = useCallback(
    (musicVolume: number) => {
      void defaultAudioManager.unlockFromGesture();
      updatePreferences((prev) => ({ ...prev, musicVolume }));
    },
    [updatePreferences],
  );

  const setSfxMuted = useCallback(
    (sfxMuted: boolean) => {
      void defaultAudioManager.unlockFromGesture();
      updatePreferences((prev) => ({ ...prev, sfxMuted }));
    },
    [updatePreferences],
  );

  const setSfxVolume = useCallback(
    (sfxVolume: number) => {
      void defaultAudioManager.unlockFromGesture();
      updatePreferences((prev) => ({ ...prev, sfxVolume }));
    },
    [updatePreferences],
  );

  const playSfx = useCallback(
    (event: SoundEffectEvent, dedupeKey?: string) =>
      defaultAudioManager.playSfx(event, dedupeKey),
    [],
  );

  const value = useMemo<AppPreferencesContextValue>(
    () => ({
      preferences,
      resolvedTheme,
      setTheme,
      setTextSize,
      setMusicMuted,
      setMusicVolume,
      setSfxMuted,
      setSfxVolume,
      playSfx,
    }),
    [
      preferences,
      resolvedTheme,
      setTheme,
      setTextSize,
      setMusicMuted,
      setMusicVolume,
      setSfxMuted,
      setSfxVolume,
      playSfx,
    ],
  );

  return (
    <AppPreferencesContext.Provider value={value}>
      {children}
    </AppPreferencesContext.Provider>
  );
}
