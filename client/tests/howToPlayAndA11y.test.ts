import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_PREFERENCES_STORAGE_KEY,
  DEFAULT_APP_PREFERENCES,
  readAppPreferences,
  writeAppPreferences,
} from '../src/features/preferences/appPreferences.js';
import { HowToPlayModal } from '../src/features/preferences/HowToPlayModal.js';
import {
  PreferencesQuickBar,
  SettingsModal,
} from '../src/features/preferences/SettingsModal.js';
import { applyTextSizePreference } from '../src/features/preferences/themeManager.js';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('M6.6 How to Play & Accessibility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists textSize preference and falls back safely on invalid values', () => {
    const storage = createMemoryStorage();
    expect(readAppPreferences(storage)).toEqual(DEFAULT_APP_PREFERENCES);
    expect(DEFAULT_APP_PREFERENCES.textSize).toBe('default');

    writeAppPreferences(
      {
        ...DEFAULT_APP_PREFERENCES,
        textSize: 'large',
      },
      storage,
    );
    expect(readAppPreferences(storage).textSize).toBe('large');

    writeAppPreferences(
      {
        ...DEFAULT_APP_PREFERENCES,
        textSize: 'small',
      },
      storage,
    );
    expect(readAppPreferences(storage).textSize).toBe('small');

    storage.setItem(
      APP_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        theme: 'dark',
        textSize: 'huge',
      }),
    );
    expect(readAppPreferences(storage)).toEqual({
      ...DEFAULT_APP_PREFERENCES,
      theme: 'dark',
      textSize: 'default',
    });
  });

  it('applies textSize preference to the root element dataset', () => {
    const rootElement = {
      dataset: {} as Record<string, string | undefined>,
    } as unknown as HTMLElement;

    applyTextSizePreference('small', rootElement);
    expect(rootElement.dataset.textSize).toBe('small');

    applyTextSizePreference('default', rootElement);
    expect(rootElement.dataset.textSize).toBe('default');

    applyTextSizePreference('large', rootElement);
    expect(rootElement.dataset.textSize).toBe('large');
  });

  it('does not render HowToPlayModal when closed and renders all 8 topics when open', () => {
    const closedHtml = renderToStaticMarkup(
      createElement(HowToPlayModal, {
        isOpen: false,
        onClose: () => undefined,
      }),
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      createElement(HowToPlayModal, {
        isOpen: true,
        onClose: () => undefined,
      }),
    );

    expect(openHtml).toContain('data-testid="how-to-play-modal"');
    expect(openHtml).toContain('data-testid="close-how-to-play-btn"');
    expect(openHtml).toContain('Objective');
    expect(openHtml).toContain('Match Structure');
    expect(openHtml).toContain('Drawing Tools');
    expect(openHtml).toContain('Submitting &amp; Locking');
    expect(openHtml).toContain('Reveal &amp; AI Judging');
    expect(openHtml).toContain('Scoring Criteria');
    expect(openHtml).toContain('Winning &amp; Sudden Death');
    expect(openHtml).toContain('Disconnects &amp; Refresh');
    expect(openHtml).toContain('Recognizability');
    expect(openHtml).toContain('Key visual features');
    expect(openHtml).toContain('Relevance');
    expect(openHtml).toContain('Completeness');
  });

  it('renders How to Play entry point in PreferencesQuickBar without launching automatically', () => {
    const html = renderToStaticMarkup(createElement(PreferencesQuickBar));
    expect(html).toContain('data-testid="open-how-to-play-btn"');
    expect(html).toContain('data-testid="open-settings-btn"');
    expect(html).toContain('data-testid="quick-music-mute-btn"');
    expect(html).toContain('data-testid="quick-sfx-mute-btn"');
    expect(html).not.toContain('data-testid="how-to-play-modal"');
  });

  it('renders Text Size radio options in SettingsModal with accurate aria-checked state', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsModal, {
        isOpen: true,
        onClose: () => undefined,
        preferences: {
          ...DEFAULT_APP_PREFERENCES,
          textSize: 'large',
        },
        resolvedTheme: 'light',
      }),
    );

    expect(html).toContain('data-testid="text-size-option-small"');
    expect(html).toContain('data-testid="text-size-option-default"');
    expect(html).toContain('data-testid="text-size-option-large"');
    expect(html).toContain(
      'aria-checked="false" data-testid="text-size-option-small"',
    );
    expect(html).toContain(
      'aria-checked="false" data-testid="text-size-option-default"',
    );
    expect(html).toContain(
      'aria-checked="true" data-testid="text-size-option-large"',
    );
  });
});
