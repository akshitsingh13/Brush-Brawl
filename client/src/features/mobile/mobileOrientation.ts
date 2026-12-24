const ORIENTATION_DISMISS_STORAGE_KEY =
  'draw-battle:orientation-prompt-dismissed';

export interface ViewportSnapshot {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly hasCoarsePointer: boolean;
  readonly maxTouchPoints: number;
  readonly matchesPortraitMedia: boolean | null;
}

/**
 * Pure predicate that identifies a phone-sized touch device without relying
 * solely on user-agent strings. Tablets (short side >= 744px) and desktops
 * return false.
 */
export function isMobilePhoneViewport(snapshot: ViewportSnapshot): boolean {
  const shortSide = Math.min(snapshot.innerWidth, snapshot.innerHeight);
  if (shortSide <= 0 || shortSide > 600) {
    return false;
  }

  return snapshot.hasCoarsePointer || snapshot.maxTouchPoints > 0;
}

/**
 * Pure predicate for whether the viewport is currently in portrait.
 */
export function isPortraitViewport(snapshot: ViewportSnapshot): boolean {
  if (snapshot.matchesPortraitMedia !== null) {
    return snapshot.matchesPortraitMedia;
  }
  return snapshot.innerHeight >= snapshot.innerWidth;
}

export function readCurrentViewportSnapshot(): ViewportSnapshot | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const hasCoarsePointer =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false;
  const matchesPortraitMedia =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(orientation: portrait)').matches
      : null;

  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    hasCoarsePointer,
    maxTouchPoints:
      typeof navigator !== 'undefined' ? (navigator.maxTouchPoints ?? 0) : 0,
    matchesPortraitMedia,
  };
}

export function readOrientationPromptDismissed(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return (
      window.sessionStorage.getItem(ORIENTATION_DISMISS_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export function writeOrientationPromptDismissed(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.sessionStorage.setItem(ORIENTATION_DISMISS_STORAGE_KEY, '1');
  } catch {
    // Ignore storage failures in private browsing modes.
  }
}

export type OrientationLockAttemptResult = 'locked' | 'unavailable';

/**
 * Attempts to lock the browser to landscape orientation using the Screen
 * Orientation API when supported and permitted; never throws.
 */
export async function tryLockLandscapeOrientation(): Promise<OrientationLockAttemptResult> {
  if (typeof screen === 'undefined') {
    return 'unavailable';
  }

  const orientation = screen.orientation as
    | (ScreenOrientation & { lock?: (orientation: string) => Promise<void> })
    | undefined;

  if (!orientation || typeof orientation.lock !== 'function') {
    return 'unavailable';
  }

  try {
    await orientation.lock('landscape');
    return 'locked';
  } catch {
    return 'unavailable';
  }
}
