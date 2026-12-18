import { useEffect, useRef } from 'react';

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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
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
        className="flex max-h-[85vh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-3xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-6 text-[var(--db-ink,#242238)] shadow-xl"
        data-testid="how-to-play-modal"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="how-to-play-title" className="text-xl font-extrabold">
            How to Play
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            className="btn btn-secondary btn-sm"
            data-testid="close-how-to-play-btn"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <ol className="flex flex-col gap-3 pl-0 list-none m-0">
          {HOW_TO_PLAY_SECTIONS.map((section) => (
            <li
              key={section.title}
              className="rounded-2xl border border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface,#FFFFFF)] p-3"
            >
              <h3 className="text-sm font-extrabold">{section.title}</h3>
              <p className="mt-1 text-sm text-[var(--db-ink-muted,#5A5672)]">
                {section.body}
              </p>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
