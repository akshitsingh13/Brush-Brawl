import { expect, test } from '@playwright/test';

test.describe('M7.2 Journey A — Demo mode end-to-end', () => {
  test('opens demo without guest session, plays round, reveals simulated opponent/scores, replays, and exits cleanly', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const liveMatchRequests: string[] = [];

    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('request', (req) => {
      const url = req.url();
      if (
        url.includes('/api/rooms') ||
        (url.includes('/api/guest') && req.method() === 'POST')
      ) {
        liveMatchRequests.push(`${req.method()} ${url}`);
      }
    });

    await page.goto('/');
    await page.getByTestId('try-demo-home-btn').click();

    await expect(page.getByTestId('demo-match-screen')).toBeVisible();
    await expect(page.getByTestId('demo-mode-badge')).toHaveText('DEMO MODE');
    await expect(page.getByTestId('demo-disclosure-card')).toBeVisible();

    // Select Easy difficulty and start
    await page.getByTestId('demo-difficulty-easy').click();
    await page.getByTestId('demo-start-btn').click();

    await expect(page.getByTestId('demo-drawing-stage')).toBeVisible();
    const firstWord = await page.getByTestId('demo-round-word').textContent();
    expect(firstWord).toMatch(/^Draw: .+/);

    // Opponent drawing must not be visible before reveal; export PNG must be disabled
    await expect(page.getByTestId('demo-opponent-result')).toHaveCount(0);
    await expect(page.getByTestId('btn-export-png')).toHaveCount(0);

    // Draw on the real canvas and submit early
    const canvas = page
      .getByTestId('drawing-workspace')
      .locator('canvas')
      .first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(
      box!.x + box!.width * 0.3,
      box!.y + box!.height * 0.3,
    );
    await page.mouse.down();
    await page.mouse.move(
      box!.x + box!.width * 0.7,
      box!.y + box!.height * 0.6,
    );
    await page.mouse.up();

    await page.getByTestId('demo-submit-btn').click();

    await expect(page.getByTestId('demo-results-card')).toBeVisible();
    await expect(page.getByTestId('demo-score-disclosure')).toBeVisible();
    await expect(page.getByTestId('demo-player-result')).toBeVisible();
    await expect(page.getByTestId('demo-opponent-result')).toBeVisible();
    await expect(page.getByTestId('download-drawing-btn')).toHaveCount(0);
    await expect(page.getByTestId('share-drawing-btn')).toHaveCount(0);

    // Play Demo Again starts a fresh round with a newly selected word
    await page.getByTestId('demo-play-again-btn').click();
    await expect(page.getByTestId('demo-drawing-stage')).toBeVisible();
    const replayWord = await page.getByTestId('demo-round-word').textContent();
    expect(replayWord).toMatch(/^Draw: .+/);
    expect(replayWord).not.toBe(firstWord);

    // Exit Demo returns to normal Guest Entry flow
    await page.getByTestId('demo-exit-btn').click();
    await expect(page.getByLabel('Username')).toBeVisible();

    expect(liveMatchRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
