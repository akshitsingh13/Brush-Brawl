import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  MascotAvatar,
  PaperCard,
  StickerBadge,
  StudioButton,
  StudioModal,
  StudioShell,
} from '../src/components/ui';
import { AVATAR_DISPLAY } from '../src/features/guest/avatarDisplay';
import { MASCOT_BY_AVATAR } from '../src/features/guest/mascotAssets';

describe('D2 Creative Studio design system & mascot mapping', () => {
  it('maps all 8 Avatar IDs to the exact Stitch mascot names and distinct image paths', () => {
    const expected: Record<string, string> = {
      pencil: 'Specs Cat',
      palette: 'Bandit Pal',
      brush: 'Beret Fox',
      marker: 'Inky Octo',
      spark: 'Turbo Frog',
      crayon: 'Crayon Bear',
      easel: 'Fold Crow',
      eraser: 'Rub Pup',
    };

    const imageSources = new Set<string>();
    for (const [avatarId, mascotName] of Object.entries(expected)) {
      const meta = MASCOT_BY_AVATAR[avatarId as keyof typeof MASCOT_BY_AVATAR];
      expect(meta).toBeDefined();
      expect(meta.name).toBe(mascotName);
      expect(meta.imageSrc.length).toBeGreaterThan(0);
      imageSources.add(meta.imageSrc);

      const display = AVATAR_DISPLAY[avatarId as keyof typeof AVATAR_DISPLAY];
      expect(display.mascotName).toBe(mascotName);
      expect(display.imageSrc).toBe(meta.imageSrc);
      expect(display.label.length).toBeGreaterThan(0);
      expect(display.symbol.length).toBeGreaterThan(0);
    }

    expect(imageSources.size).toBe(8);
  });

  it('renders MascotAvatar with requested size, ring, and optional name', () => {
    const html = renderToStaticMarkup(
      createElement(MascotAvatar, {
        avatar: 'crayon',
        size: 'xl',
        ring: 'primary',
        showName: true,
      }),
    );

    expect(html).toContain('studio-mascot__frame--xl');
    expect(html).toContain('studio-mascot__frame--ring-primary');
    expect(html).toContain('width="112"');
    expect(html).toContain('height="112"');
    expect(html).toContain('Crayon Bear');
  });

  it('renders StudioShell, PaperCard, StudioButton, and StickerBadge with Concept B classes', () => {
    const html = renderToStaticMarkup(
      createElement(
        StudioShell,
        {
          header: createElement(StickerBadge, { tone: 'tertiary' }, 'RND 2/3'),
        },
        createElement(
          PaperCard,
          { variant: 'canvas', shadow: 'lg', radius: 'xl' },
          createElement(
            StudioButton,
            { variant: 'primary', size: 'lg' },
            'Play Now',
          ),
        ),
      ),
    );

    expect(html).toContain('studio-shell sketch-grid');
    expect(html).toContain('studio-badge studio-badge--tertiary');
    expect(html).toContain(
      'studio-card studio-card--canvas studio-card--radius-xl paper-shadow-lg',
    );
    expect(html).toContain('studio-btn studio-btn--primary studio-btn--lg');
    expect(html).toContain('Play Now');
  });

  it('renders StudioModal only when open with accessible dialog attributes', () => {
    const closedHtml = renderToStaticMarkup(
      createElement(
        StudioModal,
        { isOpen: false, title: 'Settings', onClose: () => {} },
        'Body',
      ),
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      createElement(
        StudioModal,
        { isOpen: true, title: 'Preferences', onClose: () => {} },
        'Theme Controls',
      ),
    );
    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('Preferences');
    expect(openHtml).toContain('aria-label="Close dialog"');
    expect(openHtml).toContain('Theme Controls');
  });
});
