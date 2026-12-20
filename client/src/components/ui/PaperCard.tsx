import type { HTMLAttributes, ReactNode } from 'react';

export type PaperCardVariant = 'paper' | 'warm' | 'canvas';
export type PaperCardShadow = 'sm' | 'md' | 'lg' | 'none';
export type PaperCardRadius = 'lg' | 'xl';

export interface PaperCardProps extends HTMLAttributes<HTMLDivElement> {
  readonly variant?: PaperCardVariant;
  readonly shadow?: PaperCardShadow;
  readonly radius?: PaperCardRadius;
  readonly children: ReactNode;
}

const SHADOW_CLASS: Record<PaperCardShadow, string> = {
  none: '',
  sm: 'paper-shadow-sm',
  md: 'paper-shadow',
  lg: 'paper-shadow-lg',
};

/**
 * Ink-outlined card container using Concept B warm-paper or canvas-white
 * surfaces and hard-offset charcoal shadows.
 */
export function PaperCard({
  variant = 'paper',
  shadow = 'md',
  radius = 'lg',
  className = '',
  children,
  ...rest
}: PaperCardProps) {
  const radiusClass = radius === 'xl' ? 'studio-card--radius-xl' : '';
  const classes = [
    'studio-card',
    `studio-card--${variant}`,
    radiusClass,
    SHADOW_CLASS[shadow],
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} {...rest}>
      {children}
    </div>
  );
}
