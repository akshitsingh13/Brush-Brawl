import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';

export type StudioButtonVariant =
  'primary' | 'secondary' | 'tertiary' | 'neutral' | 'danger';
export type StudioButtonSize = 'sm' | 'md' | 'lg';

export interface StudioButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly ref?: Ref<HTMLButtonElement>;
  readonly variant?: StudioButtonVariant;
  readonly size?: StudioButtonSize;
  readonly children: ReactNode;
}

/**
 * Tactile pill button with ink outline, hard-offset shadow, and press feedback.
 */
export function StudioButton({
  ref,
  variant = 'primary',
  size = 'md',
  type = 'button',
  className = '',
  children,
  ...rest
}: StudioButtonProps) {
  const classes = [
    'studio-btn',
    `studio-btn--${variant}`,
    `studio-btn--${size}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button ref={ref} type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}
