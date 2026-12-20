import { useEffect, useId, type ReactNode } from 'react';

export interface StudioModalProps {
  readonly isOpen: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly closeLabel?: string;
  readonly children: ReactNode;
}

/**
 * Accessible Creative Studio modal dialog with Escape key and backdrop close.
 */
export function StudioModal({
  isOpen,
  title,
  onClose,
  closeLabel = 'Close dialog',
  children,
}: StudioModalProps) {
  const titleId = useId();

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="studio-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="studio-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="studio-modal__header">
          <h2 id={titleId} className="studio-modal__title">
            {title}
          </h2>
          <button
            type="button"
            className="studio-modal__close"
            onClick={onClose}
            aria-label={closeLabel}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <div>{children}</div>
      </div>
    </div>
  );
}
