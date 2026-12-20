import type { ReactNode } from 'react';

export interface StudioShellProps {
  readonly header?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * Top-level Creative Studio page shell applying the warm paper sketchbook grid
 * and responsive max-width layout container.
 */
export function StudioShell({
  header,
  children,
  className = '',
}: StudioShellProps) {
  return (
    <div className={`studio-shell sketch-grid ${className}`.trim()}>
      {header ? (
        <header className="studio-shell__header">{header}</header>
      ) : null}
      <main className="studio-shell__main">{children}</main>
    </div>
  );
}
