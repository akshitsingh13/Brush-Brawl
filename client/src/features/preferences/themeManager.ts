import type { TextSizePreference, ThemePreference } from './appPreferences';

export type ResolvedTheme = 'light' | 'dark';

export function applyTextSizePreference(
  textSize: TextSizePreference,
  rootElement: HTMLElement | null = typeof document !== 'undefined'
    ? document.documentElement
    : null,
): void {
  if (!rootElement) {
    return;
  }
  rootElement.dataset.textSize = textSize;
}

export interface MediaQueryListLike {
  readonly matches: boolean;
  addEventListener?: (
    type: 'change',
    listener: (event: { matches: boolean }) => void,
  ) => void;
  removeEventListener?: (
    type: 'change',
    listener: (event: { matches: boolean }) => void,
  ) => void;
}

export function getSystemResolvedTheme(
  matchMediaFn:
    ((query: string) => MediaQueryListLike) | undefined = typeof window !==
    'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia.bind(window)
    : undefined,
): ResolvedTheme {
  if (!matchMediaFn) {
    return 'dark';
  }
  try {
    return matchMediaFn('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  } catch {
    return 'dark';
  }
}

export function resolveEffectiveTheme(
  preference: ThemePreference,
  systemTheme: ResolvedTheme = getSystemResolvedTheme(),
): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') {
    return preference;
  }
  return systemTheme;
}

export function applyResolvedTheme(
  resolved: ResolvedTheme,
  rootElement: HTMLElement | null = typeof document !== 'undefined'
    ? document.documentElement
    : null,
): void {
  if (!rootElement) {
    return;
  }
  rootElement.dataset.theme = resolved;
  rootElement.style.colorScheme = resolved;
}

/**
 * Subscribes to OS color-scheme changes while `preference === 'system'`.
 * Returns a cleanup function to detach the listener.
 */
export function subscribeSystemThemeChanges(
  preference: ThemePreference,
  onResolvedChange: (resolved: ResolvedTheme) => void,
  matchMediaFn:
    ((query: string) => MediaQueryListLike) | undefined = typeof window !==
    'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia.bind(window)
    : undefined,
): () => void {
  if (preference !== 'system' || !matchMediaFn) {
    return () => {};
  }

  let mql: MediaQueryListLike;
  try {
    mql = matchMediaFn('(prefers-color-scheme: dark)');
  } catch {
    return () => {};
  }

  const handleChange = (event: { matches: boolean }) => {
    onResolvedChange(event.matches ? 'dark' : 'light');
  };

  mql.addEventListener?.('change', handleChange);
  return () => {
    mql.removeEventListener?.('change', handleChange);
  };
}
