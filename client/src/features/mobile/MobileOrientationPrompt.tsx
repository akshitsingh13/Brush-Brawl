import { useEffect, useState } from 'react';
import { StudioButton } from '../../components/ui';
import {
  isMobilePhoneViewport,
  isPortraitViewport,
  readCurrentViewportSnapshot,
  readOrientationPromptDismissed,
  tryLockLandscapeOrientation,
  writeOrientationPromptDismissed,
} from './mobileOrientation';

/**
 * Non-blocking Concept B pop-in shown once per session on mobile phones in
 * portrait orientation, inviting players to switch to landscape for a larger
 * drawing canvas.
 */
export function MobileOrientationPrompt() {
  const [isVisible, setIsVisible] = useState(false);
  const [isDismissed, setIsDismissed] = useState(() =>
    readOrientationPromptDismissed(),
  );
  const [isLocking, setIsLocking] = useState(false);
  const [manualRotateHint, setManualRotateHint] = useState(false);

  useEffect(() => {
    function syncVisibility() {
      if (isDismissed) {
        setIsVisible(false);
        return;
      }
      const snapshot = readCurrentViewportSnapshot();
      if (!snapshot) {
        setIsVisible(false);
        return;
      }
      const shouldShow =
        isMobilePhoneViewport(snapshot) && isPortraitViewport(snapshot);
      setIsVisible(shouldShow);
    }

    syncVisibility();
    window.addEventListener('resize', syncVisibility);
    window.addEventListener('orientationchange', syncVisibility);
    return () => {
      window.removeEventListener('resize', syncVisibility);
      window.removeEventListener('orientationchange', syncVisibility);
    };
  }, [isDismissed]);

  if (!isVisible || isDismissed) {
    return null;
  }

  function handleDismiss() {
    writeOrientationPromptDismissed();
    setIsDismissed(true);
    setIsVisible(false);
  }

  async function handleSwitchToLandscape() {
    if (isLocking) {
      return;
    }
    setIsLocking(true);
    const result = await tryLockLandscapeOrientation();
    setIsLocking(false);

    if (result === 'locked') {
      setManualRotateHint(false);
      return;
    }
    setManualRotateHint(true);
  }

  return (
    <aside
      className="studio-orientation-popin"
      role="region"
      aria-label="Landscape mode suggestion"
      data-testid="mobile-orientation-prompt"
    >
      <div className="studio-orientation-popin__card">
        <div className="studio-orientation-popin__top">
          <div className="studio-orientation-popin__icon" aria-hidden="true">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="2" y="6" width="20" height="12" rx="2.5" />
              <path d="M17 2l3 2-3 2" />
            </svg>
          </div>
          <div className="studio-orientation-popin__copy">
            <h2 className="studio-orientation-popin__title">
              More room to draw!
            </h2>
            <p className="studio-orientation-popin__body">
              {manualRotateHint
                ? 'Auto-rotate is unavailable in this browser — rotate your phone sideways for a bigger canvas.'
                : 'Play Brush-Brawl in landscape for a bigger canvas and a better drawing experience.'}
            </p>
          </div>
          <button
            type="button"
            className="studio-orientation-popin__close"
            aria-label="Dismiss landscape suggestion"
            data-testid="orientation-dismiss-btn"
            onClick={handleDismiss}
          >
            ×
          </button>
        </div>

        <div className="studio-orientation-popin__actions">
          {!manualRotateHint ? (
            <StudioButton
              variant="primary"
              size="sm"
              disabled={isLocking}
              data-testid="orientation-switch-btn"
              onClick={() => void handleSwitchToLandscape()}
            >
              {isLocking ? 'Rotating…' : 'Switch to Landscape'}
            </StudioButton>
          ) : null}
          <StudioButton
            variant="neutral"
            size="sm"
            data-testid="orientation-stay-btn"
            onClick={handleDismiss}
          >
            {manualRotateHint ? 'Got it' : 'Stay in Portrait'}
          </StudioButton>
        </div>
      </div>
    </aside>
  );
}
