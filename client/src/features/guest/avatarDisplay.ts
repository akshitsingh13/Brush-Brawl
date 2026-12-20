import type { Avatar } from '@draw-battle/shared';
import { MASCOT_BY_AVATAR } from './mascotAssets';

export interface AvatarDisplayMeta {
  readonly label: string;
  readonly symbol: string;
  readonly mascotName: string;
  readonly imageSrc: string;
  readonly alt: string;
}

export const AVATAR_DISPLAY: Record<Avatar, AvatarDisplayMeta> = {
  brush: {
    label: 'Brush',
    symbol: '🖌️',
    mascotName: MASCOT_BY_AVATAR.brush.name,
    imageSrc: MASCOT_BY_AVATAR.brush.imageSrc,
    alt: MASCOT_BY_AVATAR.brush.alt,
  },
  pencil: {
    label: 'Pencil',
    symbol: '✏️',
    mascotName: MASCOT_BY_AVATAR.pencil.name,
    imageSrc: MASCOT_BY_AVATAR.pencil.imageSrc,
    alt: MASCOT_BY_AVATAR.pencil.alt,
  },
  palette: {
    label: 'Palette',
    symbol: '🎨',
    mascotName: MASCOT_BY_AVATAR.palette.name,
    imageSrc: MASCOT_BY_AVATAR.palette.imageSrc,
    alt: MASCOT_BY_AVATAR.palette.alt,
  },
  crayon: {
    label: 'Crayon',
    symbol: '🖍️',
    mascotName: MASCOT_BY_AVATAR.crayon.name,
    imageSrc: MASCOT_BY_AVATAR.crayon.imageSrc,
    alt: MASCOT_BY_AVATAR.crayon.alt,
  },
  marker: {
    label: 'Marker',
    symbol: '🖊️',
    mascotName: MASCOT_BY_AVATAR.marker.name,
    imageSrc: MASCOT_BY_AVATAR.marker.imageSrc,
    alt: MASCOT_BY_AVATAR.marker.alt,
  },
  easel: {
    label: 'Easel',
    symbol: '🖼️',
    mascotName: MASCOT_BY_AVATAR.easel.name,
    imageSrc: MASCOT_BY_AVATAR.easel.imageSrc,
    alt: MASCOT_BY_AVATAR.easel.alt,
  },
  eraser: {
    label: 'Eraser',
    symbol: '🧽',
    mascotName: MASCOT_BY_AVATAR.eraser.name,
    imageSrc: MASCOT_BY_AVATAR.eraser.imageSrc,
    alt: MASCOT_BY_AVATAR.eraser.alt,
  },
  spark: {
    label: 'Spark',
    symbol: '✨',
    mascotName: MASCOT_BY_AVATAR.spark.name,
    imageSrc: MASCOT_BY_AVATAR.spark.imageSrc,
    alt: MASCOT_BY_AVATAR.spark.alt,
  },
};
