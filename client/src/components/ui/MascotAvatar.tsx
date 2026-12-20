import type { Avatar } from '@draw-battle/shared';
import { MASCOT_BY_AVATAR } from '../../features/guest/mascotAssets';

export type MascotAvatarSize = 'sm' | 'md' | 'lg' | 'xl';
export type MascotAvatarRing = 'outline' | 'primary' | 'secondary';

export interface MascotAvatarProps {
  readonly avatar: Avatar;
  readonly size?: MascotAvatarSize;
  readonly ring?: MascotAvatarRing;
  readonly showName?: boolean;
  readonly alt?: string;
  readonly className?: string;
}

const SIZE_PX: Record<MascotAvatarSize, number> = {
  sm: 28,
  md: 40,
  lg: 64,
  xl: 112,
};

/**
 * Renders the original Concept B mascot illustration for a guest Avatar ID.
 */
export function MascotAvatar({
  avatar,
  size = 'md',
  ring = 'outline',
  showName = false,
  alt,
  className = '',
}: MascotAvatarProps) {
  const meta = MASCOT_BY_AVATAR[avatar];
  const px = SIZE_PX[size];
  const ringClass =
    ring === 'outline' ? '' : `studio-mascot__frame--ring-${ring}`;

  return (
    <span className={`studio-mascot ${className}`.trim()}>
      <span
        className={`studio-mascot__frame studio-mascot__frame--${size} ${ringClass}`.trim()}
        style={{ width: px, height: px }}
      >
        <img
          src={meta.imageSrc}
          alt={alt ?? meta.alt}
          width={px}
          height={px}
          className="studio-mascot__img"
        />
      </span>
      {showName ? (
        <span className="studio-mascot__name">{meta.name}</span>
      ) : null}
    </span>
  );
}
