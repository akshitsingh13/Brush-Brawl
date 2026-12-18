import { expect, test, type Page } from '@playwright/test';
import { setupTwoPlayerLobby } from './fixtures/twoPlayerRoom';

async function drawQuickStroke(page: Page, detailed = false): Promise<void> {
  const canvas = page
    .getByTestId('drawing-workspace')
    .locator('canvas')
    .first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(
    box!.x + box!.width * 0.25,
    box!.y + box!.height * 0.25,
  );
  await page.mouse.down();
  await page.mouse.move(
    box!.x + box!.width * 0.75,
    box!.y + box!.height * 0.75,
  );
  await page.mouse.up();
  if (detailed) {
    await page.mouse.move(
      box!.x + box!.width * 0.25,
      box!.y + box!.height * 0.75,
    );
    await page.mouse.down();
    await page.mouse.move(
      box!.x + box!.width * 0.75,
      box!.y + box!.height * 0.25,
    );
    await page.mouse.up();
    await page.mouse.move(
      box!.x + box!.width * 0.2,
      box!.y + box!.height * 0.5,
    );
    await page.mouse.down();
    await page.mouse.move(
      box!.x + box!.width * 0.8,
      box!.y + box!.height * 0.5,
    );
    await page.mouse.up();
  }
}

test.describe('M7.2 Journeys C, D & E — Full match, recovery, reactions, rematch, and forfeit', () => {
  test('completes a full 3-round two-context match with NextRoundCountdown, reactions, rematch, and return to lobby', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const session = await setupTwoPlayerLobby(browser, 'Match');
    try {
      const { pageA, pageB } = session;

      // Both players ready up and Host A starts the match
      await pageA.getByTestId('ready-toggle-btn').click();
      await pageB.getByTestId('ready-toggle-btn').click();
      await expect(pageA.getByTestId('start-match-btn')).toBeEnabled();
      await pageA.getByTestId('start-match-btn').click();

      for (let round = 1; round <= 3; round++) {
        await expect(pageA.getByTestId('match-drawing-workspace')).toBeVisible({
          timeout: 15_000,
        });
        await expect(pageB.getByTestId('match-drawing-workspace')).toBeVisible({
          timeout: 15_000,
        });

        const wordA = await pageA
          .getByTestId('active-round-word')
          .textContent();
        const wordB = await pageB
          .getByTestId('active-round-word')
          .textContent();
        expect(wordA).toBe(wordB);
        expect(wordA).toMatch(/^Draw: .+/);

        // Opponent drawing must not be exposed during active drawing
        await expect(pageA.getByTestId('reveal-card-opponent')).toHaveCount(0);
        await expect(pageB.getByTestId('reveal-card-opponent')).toHaveCount(0);

        await drawQuickStroke(pageA, true);
        if (round < 3) {
          await drawQuickStroke(pageB, false);
        }

        await pageA.getByTestId('submit-drawing-btn').click();
        await expect(pageA.getByTestId('submit-drawing-btn')).toHaveText(
          'Submitted',
        );
        await pageB.getByTestId('submit-drawing-btn').click();

        // Simultaneous reveal + deterministic mock AI scores
        await expect(pageA.getByTestId('round-reveal-panel')).toBeVisible({
          timeout: 15_000,
        });
        await expect(pageB.getByTestId('round-reveal-panel')).toBeVisible({
          timeout: 15_000,
        });
        await expect(pageA.getByTestId('round-result-summary')).toBeVisible({
          timeout: 15_000,
        });
        await expect(pageB.getByTestId('round-result-summary')).toBeVisible({
          timeout: 15_000,
        });

        if (round < 3) {
          // Dedicated NextRoundCountdown appears between rounds instead of LOBBY
          await expect(pageA.getByTestId('next-round-countdown')).toBeVisible({
            timeout: 15_000,
          });
          await expect(pageB.getByTestId('next-round-countdown')).toBeVisible({
            timeout: 15_000,
          });
          await expect(pageA.getByTestId('lobby-screen')).toHaveCount(0);
        }
      }

      // Match completed -> verify results, reactions, download control, and mutual rematch
      await expect(pageA.getByTestId('match-completion-card')).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageB.getByTestId('match-completion-card')).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        pageA.getByTestId('download-drawing-btn').first(),
      ).toBeVisible();

      await pageA.getByTestId('reaction-btn-👏').click();
      await expect(pageB.getByTestId('reaction-feed')).toContainText('👏');

      await pageA.getByTestId('play-again-btn').click();
      await expect(pageB.getByTestId('accept-rematch-btn')).toBeVisible();
      await pageB.getByTestId('accept-rematch-btn').click();

      // Rematch starts a fresh countdown -> active round
      await expect(pageA.getByTestId('match-drawing-workspace')).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageB.getByTestId('match-drawing-workspace')).toBeVisible({
        timeout: 15_000,
      });
      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });

  test('recovers active round on browser refresh and forfeits cleanly on Leave Game', async ({
    browser,
  }) => {
    const session = await setupTwoPlayerLobby(browser, 'Rec');
    try {
      const { pageA, pageB } = session;

      await pageA.getByTestId('ready-toggle-btn').click();
      await pageB.getByTestId('ready-toggle-btn').click();
      await pageA.getByTestId('start-match-btn').click();

      await expect(pageA.getByTestId('match-drawing-workspace')).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageB.getByTestId('match-drawing-workspace')).toBeVisible({
        timeout: 15_000,
      });

      const wordBefore = await pageB
        .getByTestId('active-round-word')
        .textContent();
      await drawQuickStroke(pageB);
      await pageB.getByTestId('submit-drawing-btn').click();
      await expect(pageB.getByTestId('submit-drawing-btn')).toHaveText(
        'Submitted',
      );

      // Refresh Guest B during active round: word, locked submission, and privacy must hold
      await pageB.reload();
      await expect(pageB.getByTestId('active-match-screen')).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageB.getByTestId('active-round-word')).toHaveText(
        wordBefore!,
      );
      await expect(pageB.getByTestId('submit-drawing-btn')).toHaveText(
        'Submitted',
      );
      await expect(pageB.getByTestId('reveal-card-opponent')).toHaveCount(0);

      // Host A triggers Leave Game -> Forfeit & Leave
      await pageA.getByTestId('leave-game-btn').click();
      await expect(
        pageA.getByTestId('leave-game-confirm-dialog'),
      ).toBeVisible();
      await pageA.getByTestId('confirm-leave-game-btn').click();

      // Host A returns to Room Entry; Guest B sees MATCH_COMPLETED with forfeit win
      await expect(pageA.getByTestId('guest-profile')).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageB.getByTestId('match-completion-card')).toBeVisible({
        timeout: 15_000,
      });
      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });
});
