import type { HTMLAttributes, ReactNode } from 'react';

export type StickerBadgeTone =
  'primary' | 'secondary' | 'tertiary' | 'neutral' | 'success';

export interface StickerBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  readonly tone?: StickerBadgeTone;
  readonly children: ReactNode;
}

/**
 * Tactile sticker-pill badge for round indicators, status chips, and prompts.
 */
export function StickerBadge({
  tone = 'neutral',
  className = '',
  children,
  ...rest
}: StickerBadgeProps) {
  const classes = ['studio-badge', `studio-badge--${tone}`, className]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={classes} {...rest}>
      {children}
    </span>
  );
}
