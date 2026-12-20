import { useEffect, useRef, useState } from 'react';
import { StudioButton } from '../../components/ui';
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
      className="studio-modal-backdrop"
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
        className="studio-modal"
        style={{ maxWidth: '480px' }}
        data-testid="settings-modal"
      >
        <div className="studio-modal__header">
          <h2 id="settings-modal-title" className="studio-modal__title">
            Preferences
          </h2>
          <StudioButton
            ref={closeButtonRef}
            variant="neutral"
            size="sm"
            data-testid="close-settings-btn"
            onClick={onClose}
          >
            Close
          </StudioButton>
        </div>

        <div className="studio-modal-stack">
          <section className="studio-modal-section">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
              }}
            >
              <span className="studio-label">Appearance</span>
              <span
                style={{ fontSize: '0.75rem', color: 'var(--studio-muted)' }}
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
              className="studio-segmented"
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
                    className={`studio-segmented__btn ${selected ? 'is-selected' : ''}`}
                    onClick={() => setTheme(opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="studio-modal-section">
            <span className="studio-label">Text Size</span>
            <div
              role="radiogroup"
              aria-label="Text size preference"
              className="studio-segmented"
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
                    className={`studio-segmented__btn ${selected ? 'is-selected' : ''}`}
                    onClick={() => setTextSize(opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="studio-modal-section">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
              }}
            >
              <label htmlFor="music-volume-slider" className="studio-label">
                Background Music
              </label>
              <StudioButton
                variant={preferences.musicMuted ? 'neutral' : 'tertiary'}
                size="sm"
                role="switch"
                aria-checked={!preferences.musicMuted}
                data-testid="music-mute-toggle"
                onClick={() => setMusicMuted(!preferences.musicMuted)}
              >
                {preferences.musicMuted ? 'Unmute Music' : 'Mute Music'}
              </StudioButton>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <input
                id="music-volume-slider"
                type="range"
                min={0}
                max={100}
                value={Math.round(preferences.musicVolume * 100)}
                disabled={preferences.musicMuted}
                data-testid="music-volume-slider"
                style={{ width: '100%' }}
                onChange={(e) => setMusicVolume(Number(e.target.value) / 100)}
              />
              <span
                style={{
                  minWidth: '48px',
                  textAlign: 'right',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '0.75rem',
                }}
              >
                {preferences.musicMuted
                  ? 'Muted'
                  : `${Math.round(preferences.musicVolume * 100)}%`}
              </span>
            </div>
          </section>

          <section className="studio-modal-section">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
              }}
            >
              <label htmlFor="sfx-volume-slider" className="studio-label">
                Sound Effects
              </label>
              <StudioButton
                variant={preferences.sfxMuted ? 'neutral' : 'tertiary'}
                size="sm"
                role="switch"
                aria-checked={!preferences.sfxMuted}
                data-testid="sfx-mute-toggle"
                onClick={() => setSfxMuted(!preferences.sfxMuted)}
              >
                {preferences.sfxMuted ? 'Unmute SFX' : 'Mute SFX'}
              </StudioButton>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <input
                id="sfx-volume-slider"
                type="range"
                min={0}
                max={100}
                value={Math.round(preferences.sfxVolume * 100)}
                disabled={preferences.sfxMuted}
                data-testid="sfx-volume-slider"
                style={{ width: '100%' }}
                onChange={(e) => setSfxVolume(Number(e.target.value) / 100)}
              />
              <span
                style={{
                  minWidth: '48px',
                  textAlign: 'right',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '0.75rem',
                }}
              >
                {preferences.sfxMuted
                  ? 'Muted'
                  : `${Math.round(preferences.sfxVolume * 100)}%`}
              </span>
            </div>
          </section>
        </div>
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
      <div className="studio-quick-bar" data-testid="preferences-quick-bar">
        <StudioButton
          variant="neutral"
          size="sm"
          aria-label={
            preferences.musicMuted
              ? 'Unmute background music'
              : 'Mute background music'
          }
          data-testid="quick-music-mute-btn"
          onClick={() => setMusicMuted(!preferences.musicMuted)}
        >
          {preferences.musicMuted ? 'Music Off' : 'Music On'}
        </StudioButton>
        <StudioButton
          variant="neutral"
          size="sm"
          aria-label={
            preferences.sfxMuted ? 'Unmute sound effects' : 'Mute sound effects'
          }
          data-testid="quick-sfx-mute-btn"
          onClick={() => setSfxMuted(!preferences.sfxMuted)}
        >
          {preferences.sfxMuted ? 'SFX Off' : 'SFX On'}
        </StudioButton>
        <StudioButton
          ref={helpBtnRef}
          variant="neutral"
          size="sm"
          data-testid="open-how-to-play-btn"
          onClick={() => setIsHelpOpen(true)}
        >
          How to Play
        </StudioButton>
        <StudioButton
          ref={settingsBtnRef}
          variant="neutral"
          size="sm"
          data-testid="open-settings-btn"
          onClick={() => setIsSettingsOpen(true)}
        >
          Settings
        </StudioButton>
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
