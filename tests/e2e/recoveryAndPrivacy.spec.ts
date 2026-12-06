import { expect, test } from '@playwright/test';
import { setupTwoPlayerLobby } from './fixtures/twoPlayerRoom';

test.describe('M3.7.4 Two-context lobby, reconnect, refresh, and duplicate-tab E2E', () => {
  test('1. two independent players join the same private room', async ({
    browser,
  }) => {
    const session = await setupTwoPlayerLobby(browser, 'Join');
    try {
      const { pageA, pageB, hostUsername, guestUsername, roomCode } = session;

      await expect(pageA.getByTestId('room-code')).toHaveText(roomCode);
      await expect(pageB.getByTestId('room-code')).toHaveText(roomCode);
      await expect(pageA.getByTestId('player-slot-1')).toContainText(
        hostUsername,
      );
      await expect(pageA.getByTestId('player-slot-2')).toContainText(
        guestUsername,
      );
      await expect(pageB.getByTestId('player-slot-1')).toContainText(
        '● Connected',
      );
      await expect(pageB.getByTestId('player-slot-2')).toContainText(
        '● Connected',
      );
      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });

  test('2. player disconnects and reconnects within the 30-second grace period', async ({
    browser,
  }) => {
    const session = await setupTwoPlayerLobby(browser, 'Grace');
    try {
      const { pageA, pageB, guestUsername, roomCode } = session;

      // Navigate pageB away to trigger an immediate socket disconnect and 30s grace period
      await pageB.goto('about:blank');

      await expect(pageA.getByTestId('player-slot-2')).toContainText(
        guestUsername,
      );
      await expect(pageA.getByTestId('player-slot-2')).toContainText(
        '○ Disconnected',
      );

      // Reconnect within the 30-second grace period
      await pageB.goto('/');
      await expect(pageB.getByTestId('lobby-screen')).toBeVisible();
      await expect(pageB.getByTestId('room-code')).toHaveText(roomCode);

      await expect(pageA.getByTestId('player-slot-2')).toContainText(
        '● Connected',
      );
      await expect(pageB.getByTestId('player-slot-2')).toContainText(
        '● Connected',
      );
      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });

  test('3. player refreshes browser in lobby and restores session, room, and chat', async ({
    browser,
  }) => {
    const session = await setupTwoPlayerLobby(browser, 'Refresh');
    try {
      const { pageA, pageB, hostUsername, guestUsername, roomCode } = session;

      const chatText = `Lobby check ${roomCode}`;
      await pageA.getByLabel('Message').fill(chatText);
      await pageA.getByRole('button', { name: 'Send' }).click();
      await expect(pageB.getByTestId('lobby-chat-messages')).toContainText(
        chatText,
      );

      await pageB.reload();

      await expect(pageB.getByTestId('lobby-screen')).toBeVisible();
      await expect(pageB.getByTestId('room-code')).toHaveText(roomCode);
      await expect(pageB.getByTestId('player-slot-1')).toContainText(
        hostUsername,
      );
      await expect(pageB.getByTestId('player-slot-2')).toContainText(
        guestUsername,
      );
      await expect(pageB.getByTestId('player-slot-2')).toContainText(
        '● Connected',
      );
      await expect(pageB.getByTestId('lobby-chat-messages')).toContainText(
        chatText,
      );
      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });

  test('4. duplicate tab in same context replaces old session without false disconnect on opponent', async ({
    browser,
  }) => {
    const session = await setupTwoPlayerLobby(browser, 'DupTab');
    try {
      const { contextA, pageA, pageB, hostUsername, roomCode } = session;

      // Open a second tab in context A (shares Host A's guest session cookie)
      const pageA2 = await contextA.newPage();
      session.trackPage('A2', pageA2);
      await pageA2.goto('/');

      await expect(pageA2.getByTestId('lobby-screen')).toBeVisible();
      await expect(pageA2.getByTestId('room-code')).toHaveText(roomCode);

      // Old tab A receives session:replaced notice
      await expect(pageA.getByRole('status')).toContainText(
        'This session is now active in another tab.',
      );

      // Remaining player B still sees Host A as connected (no false disconnect)
      await expect(pageB.getByTestId('player-slot-1')).toContainText(
        hostUsername,
      );
      await expect(pageB.getByTestId('player-slot-1')).toContainText(
        '● Connected',
      );

      // New tab A2 is the active session and can send lobby chat to B
      const activeMsg = `Active from tab 2 (${roomCode})`;
      await pageA2.getByLabel('Message').fill(activeMsg);
      await pageA2.getByRole('button', { name: 'Send' }).click();
      await expect(pageB.getByTestId('lobby-chat-messages')).toContainText(
        activeMsg,
      );

      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });
});
