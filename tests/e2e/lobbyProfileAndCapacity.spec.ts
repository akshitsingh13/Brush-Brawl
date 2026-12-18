import { expect, test } from '@playwright/test';
import { setupTwoPlayerLobby } from './fixtures/twoPlayerRoom';

test.describe('M7.2 Journeys B & F — Profile editing and 3rd-player capacity', () => {
  test('edits display name & avatar in lobby, rejects duplicate name, and syncs to opponent', async ({
    browser,
  }) => {
    const session = await setupTwoPlayerLobby(browser, 'Prof');
    try {
      const { pageA, pageB, guestUsername } = session;

      // Open ProfileEditor from Host A lobby
      await pageA.getByTestId('edit-profile-btn').click();
      await expect(pageA.getByTestId('profile-editor')).toBeVisible();

      // Attempt duplicate name matching Guest B -> clear 409 error
      await pageA.getByTestId('profile-username-input').fill(guestUsername);
      await pageA.getByTestId('save-profile-btn').click();
      await expect(pageA.getByTestId('profile-editor-error')).toContainText(
        'already in the room',
      );

      // Save valid updated name and avatar
      const updatedName = `New_${guestUsername}`.slice(0, 16);
      await pageA.getByTestId('profile-username-input').fill(updatedName);
      await pageA.getByTestId('profile-avatar-pencil').click();
      await pageA.getByTestId('save-profile-btn').click();

      await expect(pageA.getByTestId('profile-editor')).toHaveCount(0);
      await expect(pageA.getByTestId('player-slot-1')).toContainText(
        updatedName,
      );
      await expect(pageB.getByTestId('player-slot-1')).toContainText(
        updatedName,
      );
      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });

  test('blocks a third independent browser context from joining a full 2-player room', async ({
    browser,
  }) => {
    const session = await setupTwoPlayerLobby(browser, 'Full');
    const contextC = await browser.newContext();
    try {
      const pageC = await contextC.newPage();
      session.trackPage('C', pageC);

      const outsiderName = `Out_${Date.now().toString().slice(-5)}`;
      await pageC.goto(`/?code=${session.roomCode}`);
      await pageC.getByLabel('Username').fill(outsiderName);
      await pageC.getByRole('button', { name: 'Crayon' }).click();
      await pageC.getByRole('button', { name: 'Continue as Guest' }).click();

      await expect(pageC.getByLabel('Room Code')).toHaveValue(session.roomCode);
      await pageC.getByRole('button', { name: 'Request to Join' }).click();

      // Room is full (2/2), so the 3rd context receives an error and cannot enter
      await expect(pageC.getByRole('alert')).toBeVisible();
      await expect(pageC.getByTestId('lobby-screen')).toHaveCount(0);
      expect(session.pageErrors).toEqual([]);
    } finally {
      await contextC.close();
      await session.cleanup();
    }
  });
});
