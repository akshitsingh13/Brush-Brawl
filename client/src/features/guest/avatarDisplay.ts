import type { Avatar } from '@draw-battle/shared';

export const AVATAR_DISPLAY: Record<Avatar, { label: string; symbol: string }> =
  {
    brush: { label: 'Brush', symbol: '🖌️' },
    pencil: { label: 'Pencil', symbol: '✏️' },
    palette: { label: 'Palette', symbol: '🎨' },
    crayon: { label: 'Crayon', symbol: '🖍️' },
    marker: { label: 'Marker', symbol: '🖊️' },
    easel: { label: 'Easel', symbol: '🖼️' },
    eraser: { label: 'Eraser', symbol: '🧽' },
    spark: { label: 'Spark', symbol: '✨' },
  };
