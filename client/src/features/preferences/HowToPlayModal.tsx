import { useEffect, useRef } from 'react';
import { StudioButton } from '../../components/ui';

export interface HowToPlayModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly returnFocusTo?: HTMLElement | null;
}

const HOW_TO_PLAY_SECTIONS: ReadonlyArray<{
  readonly title: string;
  readonly body: string;
}> = [
  {
    title: '1. Objective',
    body: 'Two players join a private room, receive the exact same word, and draw it independently without seeing each other’s canvas.',
  },
  {
    title: '2. Match Structure',
    body: 'The host picks 3 or 5 rounds, word difficulty (Easy, Medium, or Hard), and round time (60s, 90s, or 120s). Both players ready up to start the 5-second countdown.',
  },
  {
    title: '3. Drawing Tools',
    body: 'Use Brush, Eraser, Line, Rectangle, Circle, Undo/Redo, Clear, and Zoom/Pan. The optional alignment grid helps you sketch and never appears in final exports or judging.',
  },
  {
    title: '4. Submitting & Locking',
    body: 'Click Submit Drawing whenever you finish early. When the timer runs out, your canvas locks automatically and your drawing is secured.',
  },
  {
    title: '5. Reveal & AI Judging',
    body: 'Both drawings are revealed together once secured, then evaluated by the Art Master. Blank canvases score 0.',
  },
  {
    title: '6. Scoring Criteria',
    body: 'Each drawing is scored out of 100 based on Recognizability, Key visual features, Relevance to the word, and Completeness—not artistic polish.',
  },
  {
    title: '7. Winning & Sudden Death',
    body: 'Round scores accumulate across the match. If scores are tied after all regular rounds, Sudden Death rounds continue until someone takes the lead.',
  },
  {
    title: '8. Disconnects & Refresh',
    body: 'Refreshing your browser automatically restores your active round, canvas, and timer. If a player disconnects during a match, they have 30 seconds to reconnect before forfeiting.',
  },
];

/**
 * On-demand How to Play dialog explaining Draw Battle rules concisely.
 * Closes on Escape or Close button and restores focus to its opener.
 */
export function HowToPlayModal({
  isOpen,
  onClose,
  returnFocusTo = null,
}: HowToPlayModalProps) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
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
      data-testid="how-to-play-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="how-to-play-title"
        className="studio-modal"
        style={{ maxWidth: '580px' }}
        data-testid="how-to-play-modal"
      >
        <div className="studio-modal__header">
          <h2 id="how-to-play-title" className="studio-modal__title">
            How to Play
          </h2>
          <StudioButton
            ref={closeButtonRef}
            variant="neutral"
            size="sm"
            data-testid="close-how-to-play-btn"
            onClick={onClose}
          >
            Close
          </StudioButton>
        </div>

        <ol className="studio-howto-list">
          {HOW_TO_PLAY_SECTIONS.map((section) => (
            <li key={section.title} className="studio-howto-item">
              <h3 className="studio-howto-item__title">{section.title}</h3>
              <p className="studio-howto-item__body">{section.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
