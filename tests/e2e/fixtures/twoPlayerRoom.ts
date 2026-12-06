import {
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

export interface TwoPlayerRoomSession {
  readonly contextA: BrowserContext;
  readonly contextB: BrowserContext;
  readonly pageA: Page;
  readonly pageB: Page;
  readonly hostUsername: string;
  readonly guestUsername: string;
  readonly roomCode: string;
  readonly pageErrors: string[];
  trackPage: (label: string, page: Page) => void;
  cleanup: () => Promise<void>;
}

/**
 * Creates two independent Playwright browser contexts, authenticates distinct
 * guest identities, creates a private room in context A, joins via invite link
 * from context B, and approves the join request.
 */
export async function setupTwoPlayerLobby(
  browser: Browser,
  prefix = 'E2E',
): Promise<TwoPlayerRoomSession> {
  const suffix = `${Date.now().toString().slice(-4)}${Math.floor(Math.random() * 90 + 10)}`;
  const hostUsername = `${prefix}H_${suffix}`.slice(0, 16);
  const guestUsername = `${prefix}G_${suffix}`.slice(0, 16);

  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageErrors: string[] = [];

  const trackPage = (label: string, page: Page) => {
    page.on('pageerror', (err) => {
      pageErrors.push(`${label}: ${err.message}`);
    });
  };

  const cleanup = async () => {
    await Promise.allSettled([contextA.close(), contextB.close()]);
  };

  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    trackPage('A', pageA);
    trackPage('B', pageB);

    // 1. Host A creates a guest session and a private room
    await pageA.goto('/');
    await pageA.getByLabel('Username').fill(hostUsername);
    await pageA.getByRole('button', { name: 'Brush' }).click();
    await pageA.getByRole('button', { name: 'Continue as Guest' }).click();

    await expect(pageA.getByTestId('guest-profile')).toBeVisible();
    await pageA.getByRole('button', { name: 'Create Room' }).click();

    await expect(pageA.getByTestId('lobby-screen')).toBeVisible();
    const roomCode =
      (await pageA.getByTestId('room-code').textContent())?.trim() ?? '';
    expect(roomCode).toHaveLength(6);

    // 2. Guest B opens invite link, creates guest session, and requests to join
    await pageB.goto(`/?code=${roomCode}`);
    await pageB.getByLabel('Username').fill(guestUsername);
    await pageB.getByRole('button', { name: 'Palette' }).click();
    await pageB.getByRole('button', { name: 'Continue as Guest' }).click();

    await expect(pageB.getByLabel('Room Code')).toHaveValue(roomCode);
    await pageB.getByRole('button', { name: 'Request to Join' }).click();
    await expect(pageB.getByTestId('join-pending-status')).toBeVisible();

    // 3. Host A approves Guest B
    const incomingRequests = pageA.getByTestId('incoming-join-requests');
    await expect(incomingRequests).toContainText(guestUsername);
    await incomingRequests.getByRole('button', { name: 'Approve' }).click();

    // 4. Both players see the synchronized 2-player lobby
    await expect(pageB.getByTestId('lobby-screen')).toBeVisible();
    await expect(pageA.getByTestId('player-slot-1')).toContainText(
      '● Connected',
    );
    await expect(pageA.getByTestId('player-slot-2')).toContainText(
      guestUsername,
    );
    await expect(pageA.getByTestId('player-slot-2')).toContainText(
      '● Connected',
    );
    await expect(pageB.getByTestId('player-slot-1')).toContainText(
      hostUsername,
    );
    await expect(pageB.getByTestId('player-slot-2')).toContainText(
      guestUsername,
    );

    return {
      contextA,
      contextB,
      pageA,
      pageB,
      hostUsername,
      guestUsername,
      roomCode,
      pageErrors,
      trackPage,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
