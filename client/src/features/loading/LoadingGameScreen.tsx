import { useEffect, useState } from 'react';
import {
  ART_MASTER_IMAGE_ALT,
  ART_MASTER_IMAGE_SRC,
} from '../drawing/roundRevealAssets';

const LOADING_STATUS_MESSAGES = [
  'Checking your session...',
  'Setting up your sketchbook...',
  'Getting everything ready...',
  'Almost there!',
] as const;

const MESSAGE_ROTATION_MS = 1800;
const EXTENDED_LOADING_THRESHOLD_MS = 4500;

function prefersReducedMotion(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Concept B "Loading Game" screen displayed while restoring an existing
 * guest session before entering the studio or lobby.
 */
export function LoadingGameScreen() {
  const [messageIndex, setMessageIndex] = useState(0);
  const [isExtended, setIsExtended] = useState(false);

  useEffect(() => {
    const extendedTimer = window.setTimeout(() => {
      setIsExtended(true);
    }, EXTENDED_LOADING_THRESHOLD_MS);

    if (prefersReducedMotion()) {
      return () => {
        window.clearTimeout(extendedTimer);
      };
    }

    const messageInterval = window.setInterval(() => {
      setMessageIndex((prev) => (prev + 1) % LOADING_STATUS_MESSAGES.length);
    }, MESSAGE_ROTATION_MS);

    return () => {
      window.clearTimeout(extendedTimer);
      window.clearInterval(messageInterval);
    };
  }, []);

  const currentMessage = LOADING_STATUS_MESSAGES[messageIndex];

  return (
    <div className="studio-loading" data-testid="loading-game-screen">
      <section
        aria-label="Loading Game"
        aria-busy="true"
        className="studio-loading__card"
      >
        <div className="studio-loading__stage">
          {/* Top-left floating pencil */}
          <svg
            viewBox="0 0 40 40"
            className="studio-loading__supply studio-loading__supply--pencil"
            aria-hidden="true"
          >
            <rect
              x="14"
              y="6"
              width="10"
              height="22"
              rx="2"
              fill="#FACC15"
              stroke="#1C1C17"
              strokeWidth="2.5"
            />
            <polygon
              points="14,28 24,28 19,36"
              fill="#FAF6EE"
              stroke="#1C1C17"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
            <rect
              x="14"
              y="4"
              width="10"
              height="5"
              rx="1"
              fill="#E63946"
              stroke="#1C1C17"
              strokeWidth="2"
            />
          </svg>

          {/* Top-right floating paintbrush */}
          <svg
            viewBox="0 0 40 40"
            className="studio-loading__supply studio-loading__supply--brush"
            aria-hidden="true"
          >
            <rect
              x="16"
              y="14"
              width="8"
              height="20"
              rx="3"
              fill="#1D4ED8"
              stroke="#1C1C17"
              strokeWidth="2.5"
            />
            <path
              d="M14 14 Q20 2 26 14 Z"
              fill="#FACC15"
              stroke="#1C1C17"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          </svg>

          {/* Bottom-left floating crayon */}
          <svg
            viewBox="0 0 36 36"
            className="studio-loading__supply studio-loading__supply--crayon"
            aria-hidden="true"
          >
            <rect
              x="13"
              y="10"
              width="10"
              height="20"
              rx="2"
              fill="#E63946"
              stroke="#1C1C17"
              strokeWidth="2.5"
            />
            <polygon
              points="14,10 22,10 18,3"
              fill="#E63946"
              stroke="#1C1C17"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          </svg>

          {/* Bottom-right floating star & mini sketch sheet */}
          <svg
            viewBox="0 0 40 40"
            className="studio-loading__supply studio-loading__supply--sheet"
            aria-hidden="true"
          >
            <rect
              x="6"
              y="8"
              width="22"
              height="26"
              rx="3"
              fill="#FFFFFF"
              stroke="#1C1C17"
              strokeWidth="2.5"
            />
            <line
              x1="11"
              y1="15"
              x2="23"
              y2="15"
              stroke="#1D4ED8"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <line
              x1="11"
              y1="21"
              x2="21"
              y2="21"
              stroke="#C9C6BF"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <path
              d="M29 4 L31.5 10 L38 10 L33 14 L35 20 L29 16 L23 20 L25 14 L20 10 L26.5 10 Z"
              fill="#FACC15"
              stroke="#1C1C17"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          </svg>

          {/* Central Art Master Mascot */}
          <div className="studio-loading__mascot">
            <div className="studio-loading__mascot-frame">
              <img
                src={ART_MASTER_IMAGE_SRC}
                alt={ART_MASTER_IMAGE_ALT}
                className="studio-loading__mascot-img"
              />
            </div>
            <span className="studio-loading__mascot-tag">The Art Master</span>
          </div>
        </div>

        <div className="studio-loading__copy">
          <h1 className="studio-loading__title">
            {isExtended
              ? 'Still Sharpening Pencils…'
              : 'Getting Your Game Ready!'}
          </h1>
          <p className="studio-loading__subtitle">
            {isExtended
              ? 'Preparing your sketchbook duel is taking a moment longer than usual.'
              : 'Preparing your sketchbook duel...'}
          </p>
        </div>

        <div className="studio-loading__progress-wrap">
          <div
            className="studio-loading__progress-track"
            role="progressbar"
            aria-label="Session preparation progress"
            aria-valuetext={currentMessage}
          >
            <div className="studio-loading__progress-inner">
              <div className="studio-loading__progress-bar">
                <span className="studio-loading__progress-dot" />
              </div>
            </div>
          </div>

          <div className="studio-loading__status-pill" role="status">
            <span className="studio-loading__status-dot" aria-hidden="true" />
            <span className="studio-loading__status-text">
              {currentMessage}
            </span>
          </div>

          {isExtended ? (
            <p className="studio-loading__extended-hint">
              Taking a bit longer than usual—hang tight while we finish checking
              your session.
            </p>
          ) : null}
        </div>
      </section>

      <p className="studio-loading__footer">
        Draw Battle • Preparing your sketchbook studio
      </p>
    </div>
  );
}
