import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_PREFERENCES_STORAGE_KEY,
  DEFAULT_APP_PREFERENCES,
  readAppPreferences,
  writeAppPreferences,
} from '../src/features/preferences/appPreferences.js';
import {
  AudioManager,
  type AudioContextLike,
} from '../src/features/preferences/audioManager.js';
import {
  PreferencesQuickBar,
  SettingsModal,
} from '../src/features/preferences/SettingsModal.js';
import {
  applyResolvedTheme,
  getSystemResolvedTheme,
  resolveEffectiveTheme,
  subscribeSystemThemeChanges,
} from '../src/features/preferences/themeManager.js';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function createMockAudioContext(
  initialState: 'suspended' | 'running' = 'suspended',
  opts: { rejectResume?: boolean } = {},
) {
  const gains: Array<{
    gain: { value: number };
    connect: ReturnType<typeof vi.fn>;
  }> = [];
  const oscillators: Array<{
    type: OscillatorType;
    frequency: { value: number };
    connect: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }> = [];

  const ctx: AudioContextLike = {
    state: initialState,
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {
      if (opts.rejectResume) {
        throw new Error('NotAllowedError: play blocked');
      }
      ctx.state = 'running';
    }),
    close: vi.fn(async () => {
      ctx.state = 'closed';
    }),
    createGain: vi.fn(() => {
      const g = { gain: { value: 1 }, connect: vi.fn() };
      gains.push(g);
      return g;
    }),
    createOscillator: vi.fn(() => {
      const osc = {
        type: 'sine' as OscillatorType,
        frequency: { value: 440 },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    }),
  };

  return { ctx, gains, oscillators };
}

describe('M6.5 App preferences, theme manager, audio manager, and Settings UI', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('persists preferences locally and recovers safely from invalid or unavailable storage', () => {
    expect(DEFAULT_APP_PREFERENCES.musicMuted).toBe(true);
    expect(DEFAULT_APP_PREFERENCES.sfxMuted).toBe(false);

    const storage = createMemoryStorage();
    expect(readAppPreferences(storage)).toEqual(DEFAULT_APP_PREFERENCES);

    const saved = writeAppPreferences(
      {
        theme: 'light',
        textSize: 'default',
        musicMuted: false,
        musicVolume: 0.8,
        sfxMuted: false,
        sfxVolume: 0.4,
      },
      storage,
    );
    expect(saved.theme).toBe('light');
    expect(saved.musicMuted).toBe(false);
    expect(readAppPreferences(storage)).toEqual(saved);

    // Invalid JSON falls back to defaults
    const corruptStorage = createMemoryStorage({
      [APP_PREFERENCES_STORAGE_KEY]: '{not-json',
    });
    expect(readAppPreferences(corruptStorage)).toEqual(DEFAULT_APP_PREFERENCES);

    // Partial/invalid fields fall back field-by-field
    const partialInvalid = createMemoryStorage({
      [APP_PREFERENCES_STORAGE_KEY]: JSON.stringify({
        theme: 'neon',
        musicMuted: true,
        musicVolume: 5,
        sfxMuted: 'yes',
        sfxVolume: -2,
      }),
    });
    expect(readAppPreferences(partialInvalid)).toEqual({
      theme: 'system',
      textSize: 'default',
      musicMuted: true,
      musicVolume: 1,
      sfxMuted: false,
      sfxVolume: 0,
    });

    // Throwing storage never crashes
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    expect(readAppPreferences(throwingStorage)).toEqual(
      DEFAULT_APP_PREFERENCES,
    );
    expect(() =>
      writeAppPreferences(DEFAULT_APP_PREFERENCES, throwingStorage),
    ).not.toThrow();
  });

  it('resolves System, Light, Dark themes and responds to OS theme changes only while System is selected', () => {
    let listener: ((event: { matches: boolean }) => void) | null = null;
    const mql = {
      matches: true,
      addEventListener: vi.fn(
        (_type: 'change', fn: (event: { matches: boolean }) => void) => {
          listener = fn;
        },
      ),
      removeEventListener: vi.fn(() => {
        listener = null;
      }),
    };
    const matchMediaMock = vi.fn(() => mql);

    expect(getSystemResolvedTheme(matchMediaMock)).toBe('dark');
    expect(resolveEffectiveTheme('system', 'dark')).toBe('dark');
    expect(resolveEffectiveTheme('light', 'dark')).toBe('light');
    expect(resolveEffectiveTheme('dark', 'light')).toBe('dark');

    const fakeRoot = {
      dataset: {} as DOMStringMap,
      style: {} as CSSStyleDeclaration,
    } as unknown as HTMLElement;
    applyResolvedTheme('light', fakeRoot);
    expect(fakeRoot.dataset.theme).toBe('light');
    expect(fakeRoot.style.colorScheme).toBe('light');

    const onChange = vi.fn();
    const unsubscribe = subscribeSystemThemeChanges(
      'system',
      onChange,
      matchMediaMock,
    );
    listener?.({ matches: false });
    expect(onChange).toHaveBeenCalledWith('light');
    unsubscribe();
    expect(mql.removeEventListener).toHaveBeenCalledTimes(1);

    // Manual override does not subscribe to OS changes
    const unsubManual = subscribeSystemThemeChanges(
      'dark',
      onChange,
      matchMediaMock,
    );
    expect(mql.addEventListener).toHaveBeenCalledTimes(1);
    unsubManual();
  });

  it('enforces autoplay gesture unlock, independent music/SFX controls, deduplication, and cleanup', async () => {
    vi.useFakeTimers();

    // 1. Missing/unsupported AudioContext fails gracefully
    const unsupported = new AudioManager({ createAudioContext: () => null });
    expect(await unsupported.unlockFromGesture()).toBe(false);
    expect(await unsupported.playSfx('round_start')).toBe(false);
    unsupported.dispose();

    // 2. Rejected resume (autoplay restriction) fails gracefully
    const blockedMock = createMockAudioContext('suspended', {
      rejectResume: true,
    });
    const blockedManager = new AudioManager({
      createAudioContext: () => blockedMock.ctx,
    });
    expect(await blockedManager.unlockFromGesture()).toBe(false);
    blockedManager.dispose();

    // 3. Normal playback with independent music/SFX controls & dedupe
    const mock = createMockAudioContext('suspended');
    let nowMs = 1000;
    const manager = new AudioManager({
      createAudioContext: () => mock.ctx,
      now: () => nowMs,
    });

    // Blocked before user interaction
    expect(await manager.startMusic()).toBe(false);
    expect(await manager.playSfx('countdown', 'cd_1')).toBe(false);

    // Unlocked after gesture: music stays OFF by default for first-time users
    expect(await manager.unlockFromGesture()).toBe(true);
    expect(manager.getState().isMusicPlaying).toBe(false);

    // Manually enabling music starts playback
    manager.setPreferences({
      ...DEFAULT_APP_PREFERENCES,
      musicMuted: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(manager.getState().isMusicPlaying).toBe(true);

    // Calling startMusic again does not restart/duplicate interval
    expect(await manager.startMusic()).toBe(true);

    // Independent mute: muting music keeps SFX active
    manager.setPreferences({
      ...DEFAULT_APP_PREFERENCES,
      musicMuted: true,
      sfxMuted: false,
      sfxVolume: 0.5,
    });
    expect(manager.getState().isMusicPlaying).toBe(false);
    expect(mock.gains[0]?.gain.value).toBe(0);
    expect(mock.gains[1]?.gain.value).toBeCloseTo(0.15);

    // Dedupe key prevents replay of the same event
    expect(await manager.playSfx('round_start', 'round_1')).toBe(true);
    const oscCountAfterFirst = mock.oscillators.length;
    nowMs += 500;
    expect(await manager.playSfx('round_start', 'round_1')).toBe(false);
    expect(mock.oscillators.length).toBe(oscCountAfterFirst);

    // Cooldown prevents rapid overlap
    expect(await manager.playSfx('countdown')).toBe(true);
    nowMs += 20;
    expect(await manager.playSfx('countdown')).toBe(false);

    manager.dispose();
    expect(mock.ctx.close).toHaveBeenCalledTimes(1);
    expect(manager.getState().isMusicPlaying).toBe(false);
  });

  it('renders SettingsModal and PreferencesQuickBar with accurate controls and labels', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsModal, {
        isOpen: true,
        onClose: () => undefined,
        preferences: {
          theme: 'system',
          textSize: 'default',
          musicMuted: false,
          musicVolume: 0.5,
          sfxMuted: true,
          sfxVolume: 0.75,
        },
        resolvedTheme: 'dark',
      }),
    );

    expect(html).toContain('data-testid="settings-modal"');
    expect(html).toContain('data-testid="theme-option-system"');
    expect(html).toContain('data-testid="theme-option-light"');
    expect(html).toContain('data-testid="theme-option-dark"');
    expect(html).toContain('Following system (dark)');
    expect(html).toContain('data-testid="music-mute-toggle"');
    expect(html).toContain('data-testid="music-volume-slider"');
    expect(html).toContain('data-testid="sfx-mute-toggle"');
    expect(html).toContain('data-testid="sfx-volume-slider"');
    expect(html).toContain('Unmute SFX');

    const quickHtml = renderToStaticMarkup(createElement(PreferencesQuickBar));
    expect(quickHtml).toContain('data-testid="preferences-quick-bar"');
    expect(quickHtml).toContain('data-testid="open-settings-btn"');
  });
});
