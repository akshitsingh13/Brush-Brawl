import { expect, test, type Page } from '@playwright/test';
import { setupTwoPlayerLobby } from './fixtures/twoPlayerRoom';

const VIEWPORTS = [
  { name: 'small-mobile', width: 320, height: 568, isTouch: true },
  { name: 'standard-mobile', width: 375, height: 812, isTouch: true },
  { name: 'large-mobile', width: 430, height: 932, isTouch: true },
  { name: 'tablet-portrait', width: 768, height: 1024, isTouch: true },
  { name: 'tablet-landscape', width: 1024, height: 768, isTouch: true },
  { name: 'laptop', width: 1366, height: 768, isTouch: false },
  { name: 'desktop', width: 1920, height: 1080, isTouch: false },
] as const;

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => {
    const innerWidth = window.innerWidth;
    const offenders: string[] = [];
    for (const el of document.querySelectorAll('*')) {
      const rect = el.getBoundingClientRect();
      if (rect.right > innerWidth + 1) {
        offenders.push(
          `${el.tagName.toLowerCase()}.${el.className?.toString().slice(0, 40)}[right=${Math.round(rect.right)}]`,
        );
      }
    }
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
      offenders: offenders.slice(0, 5),
    };
  });
  expect(
    metrics.scrollWidth,
    `${label}: scrollWidth (${metrics.scrollWidth}) exceeded innerWidth (${metrics.innerWidth}); offenders=${JSON.stringify(metrics.offenders)}`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

test.describe('M7.4 Responsive Viewports, Touch Canvas & Accessibility', () => {
  for (const vp of VIEWPORTS) {
    test(`renders key screens without horizontal overflow or clipped controls at ${vp.name} (${vp.width}x${vp.height})`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        hasTouch: vp.isTouch,
      });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      try {
        // 1. Guest Entry / Home
        await page.goto('/');
        await expect(page.getByLabel('Username')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.name} HOME`);

        // 2. Demo disclosure -> drawing -> results
        await page.getByTestId('try-demo-home-btn').click();
        await expect(page.getByTestId('demo-disclosure-card')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.name} DEMO_DISCLOSURE`);

        await page.getByTestId('demo-start-btn').click();
        await expect(page.getByTestId('demo-drawing-stage')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.name} DEMO_DRAWING`);

        const canvas = page
          .getByTestId('drawing-workspace')
          .locator('canvas')
          .first();
        const canvasBox = await canvas.boundingBox();
        expect(canvasBox).not.toBeNull();
        expect(canvasBox!.width).toBeGreaterThanOrEqual(200);
        expect(canvasBox!.height).toBeGreaterThanOrEqual(140);

        await page.getByTestId('demo-submit-btn').click();
        await expect(page.getByTestId('demo-results-card')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.name} DEMO_RESULTS`);
        await page.getByTestId('demo-exit-results-btn').click();

        // 3. How to Play & Settings modals + keyboard Escape + Theme & Text Size
        await page.getByTestId('open-how-to-play-btn').click();
        await expect(page.getByTestId('how-to-play-modal')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.name} HOW_TO_PLAY`);
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('how-to-play-modal')).toHaveCount(0);

        await page.getByTestId('open-settings-btn').click();
        await expect(page.getByTestId('settings-modal')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.name} SETTINGS`);
        await page.getByTestId('theme-option-dark').click();
        await page.getByTestId('text-size-option-large').click();
        const rootAttrs = await page.evaluate(() => ({
          theme: document.documentElement.dataset.theme,
          textSize: document.documentElement.dataset.textSize,
        }));
        expect(rootAttrs.theme).toBe('dark');
        expect(rootAttrs.textSize).toBe('large');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('settings-modal')).toHaveCount(0);

        expect(pageErrors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  test('supports mobile touch drawing, viewport resize preservation, and reduced-motion in an active 2-player match', async ({
    browser,
  }) => {
    const session = await setupTwoPlayerLobby(browser, 'Resp');
    try {
      const { pageA, pageB } = session;

      await pageA.setViewportSize({ width: 375, height: 812 });
      await pageB.setViewportSize({ width: 1366, height: 768 });
      await pageA.emulateMedia({ reducedMotion: 'reduce' });

      await assertNoHorizontalOverflow(pageA, '375x812 LOBBY');
      await pageA.getByTestId('ready-toggle-btn').click();
      await pageB.getByTestId('ready-toggle-btn').click();
      await pageA.getByTestId('start-match-btn').click();

      await expect(pageA.getByTestId('match-drawing-workspace')).toBeVisible({
        timeout: 15_000,
      });
      await assertNoHorizontalOverflow(pageA, '375x812 ACTIVE_MATCH');

      const canvas = pageA
        .getByTestId('drawing-workspace')
        .locator('canvas')
        .first();
      await canvas.scrollIntoViewIfNeeded();
      const touchAction = await canvas.evaluate(
        (el) => getComputedStyle(el).touchAction,
      );
      expect(touchAction).toBe('none');

      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await pageA.mouse.move(
        box!.x + box!.width * 0.25,
        box!.y + box!.height * 0.3,
      );
      await pageA.mouse.down();
      await pageA.mouse.move(
        box!.x + box!.width * 0.75,
        box!.y + box!.height * 0.7,
      );
      await pageA.mouse.up();

      // Resize mobile portrait -> tablet portrait and verify Undo stays enabled & no overflow
      await pageA.setViewportSize({ width: 768, height: 1024 });
      await assertNoHorizontalOverflow(pageA, '768x1024 ACTIVE_MATCH');
      await expect(pageA.getByRole('button', { name: 'Undo' })).toBeEnabled();

      // Submit and verify clean lock
      await pageA.getByTestId('submit-drawing-btn').click();
      await expect(pageA.getByTestId('submit-drawing-btn')).toHaveText(
        'Submitted',
      );
      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });
});
