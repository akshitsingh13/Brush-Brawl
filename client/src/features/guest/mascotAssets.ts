import type { Avatar } from '@draw-battle/shared';
import specsCatImg from '../../../../assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/image_1.png';
import banditPalImg from '../../../../assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/image_2.png';
import beretFoxImg from '../../../../assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/image_3.png';
import inkyOctoImg from '../../../../assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/image_4.png';
import turboFrogImg from '../../../../assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/image_5.png';
import crayonBearImg from '../../../../assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/image_6.png';
import foldCrowImg from '../../../../assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/image_7.png';
import rubPupImg from '../../../../assests/stitch_draw_battle_visual_identity/concept_b_creative_studio_moodboard_mascots/images/image_8.png';

export interface MascotAssetMeta {
  readonly avatarId: Avatar;
  readonly name: string;
  readonly alt: string;
  readonly imageSrc: string;
}

/**
 * Canonical 1-to-1 mapping between backend Avatar IDs and the 8 original
 * Concept B Creative Studio mascot illustrations.
 */
export const MASCOT_BY_AVATAR: Readonly<Record<Avatar, MascotAssetMeta>> = {
  pencil: {
    avatarId: 'pencil',
    name: 'Specs Cat',
    alt: 'Specs Cat mascot illustration',
    imageSrc: specsCatImg,
  },
  palette: {
    avatarId: 'palette',
    name: 'Bandit Pal',
    alt: 'Bandit Pal mascot illustration',
    imageSrc: banditPalImg,
  },
  brush: {
    avatarId: 'brush',
    name: 'Beret Fox',
    alt: 'Beret Fox mascot illustration',
    imageSrc: beretFoxImg,
  },
  marker: {
    avatarId: 'marker',
    name: 'Inky Octo',
    alt: 'Inky Octo mascot illustration',
    imageSrc: inkyOctoImg,
  },
  spark: {
    avatarId: 'spark',
    name: 'Turbo Frog',
    alt: 'Turbo Frog mascot illustration',
    imageSrc: turboFrogImg,
  },
  crayon: {
    avatarId: 'crayon',
    name: 'Crayon Bear',
    alt: 'Crayon Bear mascot illustration',
    imageSrc: crayonBearImg,
  },
  easel: {
    avatarId: 'easel',
    name: 'Fold Crow',
    alt: 'Fold Crow mascot illustration',
    imageSrc: foldCrowImg,
  },
  eraser: {
    avatarId: 'eraser',
    name: 'Rub Pup',
    alt: 'Rub Pup mascot illustration',
    imageSrc: rubPupImg,
  },
};
