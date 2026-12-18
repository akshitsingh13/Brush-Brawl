import { useEffect, useRef, useState } from 'react';
import type {
  AppPreferences,
  TextSizePreference,
  ThemePreference,
} from './appPreferences';
import { useAppPreferences } from './appPreferencesContext';
import { HowToPlayModal } from './HowToPlayModal';
import type { ResolvedTheme } from './themeManager';

const THEME_OPTIONS: ReadonlyArray<{
  readonly value: ThemePreference;
  readonly label: string;
}> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const TEXT_SIZE_OPTIONS: ReadonlyArray<{
  readonly value: TextSizePreference;
  readonly label: string;
}> = [
  { value: 'small', label: 'Small' },
  { value: 'default', label: 'Default' },
  { value: 'large', label: 'Large' },
];

export interface SettingsModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly returnFocusTo?: HTMLElement | null;
  readonly preferences?: AppPreferences;
  readonly resolvedTheme?: ResolvedTheme;
  readonly onSetTheme?: (theme: ThemePreference) => void;
  readonly onSetTextSize?: (textSize: TextSizePreference) => void;
  readonly onSetMusicMuted?: (muted: boolean) => void;
  readonly onSetMusicVolume?: (volume: number) => void;
  readonly onSetSfxMuted?: (muted: boolean) => void;
  readonly onSetSfxVolume?: (volume: number) => void;
}

export function SettingsModal({
  isOpen,
  onClose,
  returnFocusTo = null,
  preferences: propPreferences,
  resolvedTheme: propResolvedTheme,
  onSetTheme,
  onSetTextSize,
  onSetMusicMuted,
  onSetMusicVolume,
  onSetSfxMuted,
  onSetSfxVolume,
}: SettingsModalProps) {
  const ctx = useAppPreferences();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const preferences = propPreferences ?? ctx.preferences;
  const resolvedTheme = propResolvedTheme ?? ctx.resolvedTheme;
  const setTheme = onSetTheme ?? ctx.setTheme;
  const setTextSize = onSetTextSize ?? ctx.setTextSize;
  const setMusicMuted = onSetMusicMuted ?? ctx.setMusicMuted;
  const setMusicVolume = onSetMusicVolume ?? ctx.setMusicVolume;
  const setSfxMuted = onSetSfxMuted ?? ctx.setSfxMuted;
  const setSfxVolume = onSetSfxVolume ?? ctx.setSfxVolume;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      return;
    }
    closeButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      returnFocusTo?.focus?.();
    };
  }, [isOpen, onClose, returnFocusTo]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      data-testid="settings-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="flex w-full max-w-md flex-col gap-4 rounded-3xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-6 text-[var(--db-ink,#242238)] shadow-xl"
        data-testid="settings-modal"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="settings-modal-title" className="text-xl font-extrabold">
            Preferences
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            className="btn btn-secondary btn-sm"
            data-testid="close-settings-btn"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold">Appearance</span>
            <span
              className="text-xs font-medium text-[var(--db-ink-muted,#6B7280)]"
              data-testid="resolved-theme-label"
            >
              {preferences.theme === 'system'
                ? `Following system (${resolvedTheme})`
                : `Forced ${resolvedTheme}`}
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label="Theme preference"
            className="grid grid-cols-3 gap-2"
          >
            {THEME_OPTIONS.map((opt) => {
              const selected = preferences.theme === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`theme-option-${opt.value}`}
                  className={`rounded-xl border-2 px-3 py-2 text-sm font-bold transition-colors ${
                    selected
                      ? 'border-[var(--db-accent,#4F46E5)] bg-[var(--db-accent-soft,#EEF2FF)] text-[var(--db-accent,#4F46E5)]'
                      : 'border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface,#FFFFFF)] text-[var(--db-ink,#242238)]'
                  }`}
                  onClick={() => setTheme(opt.value)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-2 border-t border-[var(--db-border,#E5E7EB)] pt-3">
          <span className="text-sm font-bold">Text Size</span>
          <div
            role="radiogroup"
            aria-label="Text size preference"
            className="grid grid-cols-3 gap-2"
          >
            {TEXT_SIZE_OPTIONS.map((opt) => {
              const selected = preferences.textSize === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`text-size-option-${opt.value}`}
                  className={`rounded-xl border-2 px-3 py-2 text-sm font-bold transition-colors ${
                    selected
                      ? 'border-[var(--db-accent,#4F46E5)] bg-[var(--db-accent-soft,#EEF2FF)] text-[var(--db-accent,#4F46E5)]'
                      : 'border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface,#FFFFFF)] text-[var(--db-ink,#242238)]'
                  }`}
                  onClick={() => setTextSize(opt.value)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-2 border-t border-[var(--db-border,#E5E7EB)] pt-3">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="music-volume-slider" className="text-sm font-bold">
              Background Music
            </label>
            <button
              type="button"
              role="switch"
              aria-checked={!preferences.musicMuted}
              className="btn btn-secondary btn-sm"
              data-testid="music-mute-toggle"
              onClick={() => setMusicMuted(!preferences.musicMuted)}
            >
              {preferences.musicMuted ? 'Unmute Music' : 'Mute Music'}
            </button>
          </div>
          <div className="flex items-center gap-3">
            <input
              id="music-volume-slider"
              type="range"
              min={0}
              max={100}
              value={Math.round(preferences.musicVolume * 100)}
              disabled={preferences.musicMuted}
              data-testid="music-volume-slider"
              className="w-full"
              onChange={(e) => setMusicVolume(Number(e.target.value) / 100)}
            />
            <span className="w-10 text-right text-xs font-semibold">
              {preferences.musicMuted
                ? 'Muted'
                : `${Math.round(preferences.musicVolume * 100)}%`}
            </span>
          </div>
        </section>

        <section className="flex flex-col gap-2 border-t border-[var(--db-border,#E5E7EB)] pt-3">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="sfx-volume-slider" className="text-sm font-bold">
              Sound Effects
            </label>
            <button
              type="button"
              role="switch"
              aria-checked={!preferences.sfxMuted}
              className="btn btn-secondary btn-sm"
              data-testid="sfx-mute-toggle"
              onClick={() => setSfxMuted(!preferences.sfxMuted)}
            >
              {preferences.sfxMuted ? 'Unmute SFX' : 'Mute SFX'}
            </button>
          </div>
          <div className="flex items-center gap-3">
            <input
              id="sfx-volume-slider"
              type="range"
              min={0}
              max={100}
              value={Math.round(preferences.sfxVolume * 100)}
              disabled={preferences.sfxMuted}
              data-testid="sfx-volume-slider"
              className="w-full"
              onChange={(e) => setSfxVolume(Number(e.target.value) / 100)}
            />
            <span className="w-10 text-right text-xs font-semibold">
              {preferences.sfxMuted
                ? 'Muted'
                : `${Math.round(preferences.sfxVolume * 100)}%`}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}

/**
 * Compact header bar for opening Settings and quick audio mutes without
 * obstructing the drawing canvas or gameplay controls.
 */
export function PreferencesQuickBar() {
  const { preferences, setMusicMuted, setSfxMuted } = useAppPreferences();
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const helpBtnRef = useRef<HTMLButtonElement | null>(null);

  return (
    <>
      <div
        className="flex flex-wrap items-center justify-end gap-1.5"
        data-testid="preferences-quick-bar"
      >
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-label={
            preferences.musicMuted
              ? 'Unmute background music'
              : 'Mute background music'
          }
          data-testid="quick-music-mute-btn"
          onClick={() => setMusicMuted(!preferences.musicMuted)}
        >
          {preferences.musicMuted ? 'Music Off' : 'Music On'}
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-label={
            preferences.sfxMuted ? 'Unmute sound effects' : 'Mute sound effects'
          }
          data-testid="quick-sfx-mute-btn"
          onClick={() => setSfxMuted(!preferences.sfxMuted)}
        >
          {preferences.sfxMuted ? 'SFX Off' : 'SFX On'}
        </button>
        <button
          ref={helpBtnRef}
          type="button"
          className="btn btn-secondary btn-sm"
          data-testid="open-how-to-play-btn"
          onClick={() => setIsHelpOpen(true)}
        >
          How to Play
        </button>
        <button
          ref={settingsBtnRef}
          type="button"
          className="btn btn-secondary btn-sm"
          data-testid="open-settings-btn"
          onClick={() => setIsSettingsOpen(true)}
        >
          Settings
        </button>
      </div>
      <HowToPlayModal
        isOpen={isHelpOpen}
        onClose={() => setIsHelpOpen(false)}
        returnFocusTo={helpBtnRef.current}
      />
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        returnFocusTo={settingsBtnRef.current}
      />
    </>
  );
}
