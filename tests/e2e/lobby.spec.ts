import { expect, test } from '@playwright/test';

test.describe('M1.6b Room entry, invite links, and synchronized lobby UI', () => {
  test('completes full two-player lobby lifecycle across two independent browser contexts', async ({
    browser,
  }) => {
    const suffix = Date.now().toString().slice(-5);
    const hostUsername = `Host_${suffix}`;
    const guestUsername = `Guest_${suffix}`;

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    const pageErrors: string[] = [];
    pageA.on('pageerror', (err) => pageErrors.push(`A: ${err.message}`));
    pageB.on('pageerror', (err) => pageErrors.push(`B: ${err.message}`));

    // 1. Guest A signs in and creates a room
    await pageA.goto('/');
    await pageA.getByLabel('Username').fill(hostUsername);
    await pageA.getByRole('button', { name: 'Brush' }).click();
    await pageA.getByRole('button', { name: 'Continue as Guest' }).click();

    await expect(pageA.getByTestId('guest-profile')).toBeVisible();
    await pageA.getByRole('button', { name: 'Create Room' }).click();

    const lobbyA = pageA.getByTestId('lobby-screen');
    await expect(lobbyA).toBeVisible();
    const initialCode =
      (await pageA.getByTestId('room-code').textContent())?.trim() ?? '';
    expect(initialCode).toHaveLength(6);
    await expect(pageA.getByTestId('player-slot-2')).toContainText(
      'Waiting for a friend to join',
    );

    // 2. Guest B opens invite link ?code=..., signs in, and requests to join
    await pageB.goto(`/?code=${initialCode}`);
    await pageB.getByLabel('Username').fill(guestUsername);
    await pageB.getByRole('button', { name: 'Palette' }).click();
    await pageB.getByRole('button', { name: 'Continue as Guest' }).click();

    const roomCodeInput = pageB.getByLabel('Room Code');
    await expect(roomCodeInput).toHaveValue(initialCode);
    await pageB.getByRole('button', { name: 'Request to Join' }).click();
    await expect(pageB.getByTestId('join-pending-status')).toBeVisible();

    // 3. Guest A receives join request and approves
    const incomingRequests = pageA.getByTestId('incoming-join-requests');
    await expect(incomingRequests).toContainText(guestUsername);
    await incomingRequests.getByRole('button', { name: 'Approve' }).click();

    // 4. Both see the synchronized 2-player lobby
    const lobbyB = pageB.getByTestId('lobby-screen');
    await expect(lobbyB).toBeVisible();
    await expect(pageA.getByTestId('player-slot-2')).toContainText(
      guestUsername,
    );
    await expect(pageB.getByTestId('player-slot-1')).toContainText(
      hostUsername,
    );
    await expect(pageB.getByTestId('player-slot-2')).toContainText(
      guestUsername,
    );

    // 5. Host A changes settings and Guest B sees the update
    await pageA.getByRole('button', { name: 'Hard' }).click();
    await pageA.getByRole('button', { name: '5 Rounds' }).click();
    await pageA.getByRole('button', { name: 'Save Settings' }).click();

    const summaryB = pageB.getByTestId('settings-summary');
    await expect(summaryB).toContainText('Hard');
    await expect(summaryB).toContainText('5 rounds');

    // 6. Host A toggles joining and regenerates room code
    await pageA.getByRole('button', { name: 'Close Joining' }).click();
    await expect(pageB.getByTestId('join-open-badge')).toContainText(
      'Joining Closed',
    );
    await pageA.getByRole('button', { name: 'Open Joining' }).click();
    await expect(pageB.getByTestId('join-open-badge')).toContainText(
      'Joining Open',
    );

    await pageA.getByRole('button', { name: 'Regenerate Code' }).click();
    await expect(pageA.getByTestId('room-code')).not.toHaveText(initialCode);
    const regeneratedCode =
      (await pageA.getByTestId('room-code').textContent())?.trim() ?? '';
    await expect(pageB.getByTestId('room-code')).toHaveText(regeneratedCode);

    // 7. Host A transfers ownership and Guest B confirms
    await pageA
      .getByTestId('player-slot-2')
      .getByRole('button', { name: 'Transfer Host' })
      .click();
    const transferPromptB = pageB.getByTestId('incoming-host-transfer');
    await expect(transferPromptB).toBeVisible();
    await transferPromptB.getByRole('button', { name: 'Accept Host' }).click();

    // Guest B is now host and sees Host Match Settings; Guest A sees read-only settings
    await expect(pageB.getByText('Host Match Settings')).toBeVisible();
    await expect(pageA.getByTestId('settings-summary')).toBeVisible();

    // 8. New Host B kicks Guest A
    await pageB
      .getByTestId('player-slot-1')
      .getByRole('button', { name: 'Kick' })
      .click();
    await pageB
      .getByTestId('player-slot-1')
      .getByRole('button', { name: 'Confirm Kick' })
      .click();

    await expect(pageA.getByTestId('guest-profile')).toBeVisible();
    await expect(pageA.getByRole('status')).toContainText(
      'You were removed from the room by the host.',
    );
    await expect(pageB.getByTestId('player-slot-2')).toContainText(
      'Waiting for a friend to join',
    );

    // 9. Guest B refreshes and returns to the correct lobby
    await pageB.reload();
    await expect(pageB.getByTestId('lobby-screen')).toBeVisible();
    await expect(pageB.getByTestId('room-code')).toHaveText(regeneratedCode);

    // 10. Guest B leaves and returns to room entry while keeping guest session
    await pageB.getByRole('button', { name: 'Leave Room' }).click();
    await pageB.getByRole('button', { name: 'Confirm Leave' }).click();
    await expect(pageB.getByTestId('guest-profile')).toBeVisible();
    await expect(pageB.getByTestId('guest-profile')).toContainText(
      guestUsername,
    );

    expect(pageErrors).toEqual([]);

    await contextA.close();
    await contextB.close();
  });
});

test.describe('M1.7 Ready state & lobby chat', () => {
  test('synchronizes ready toggles and lobby chat with rate-limit feedback across two players', async ({
    browser,
  }) => {
    const suffix = Date.now().toString().slice(-5);
    const hostUsername = `ReadyHost_${suffix}`;
    const guestUsername = `ReadyGuest_${suffix}`;

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    const pageErrors: string[] = [];
    pageA.on('pageerror', (err) => pageErrors.push(`A: ${err.message}`));
    pageB.on('pageerror', (err) => pageErrors.push(`B: ${err.message}`));

    // 1. Host creates room and Guest joins via invite link
    await pageA.goto('/');
    await pageA.getByLabel('Username').fill(hostUsername);
    await pageA.getByRole('button', { name: 'Brush' }).click();
    await pageA.getByRole('button', { name: 'Continue as Guest' }).click();
    await pageA.getByRole('button', { name: 'Create Room' }).click();

    await expect(pageA.getByTestId('lobby-screen')).toBeVisible();
    const roomCode =
      (await pageA.getByTestId('room-code').textContent())?.trim() ?? '';
    expect(roomCode).toHaveLength(6);

    await pageB.goto(`/?code=${roomCode}`);
    await pageB.getByLabel('Username').fill(guestUsername);
    await pageB.getByRole('button', { name: 'Palette' }).click();
    await pageB.getByRole('button', { name: 'Continue as Guest' }).click();
    await pageB.getByRole('button', { name: 'Request to Join' }).click();

    const incomingRequests = pageA.getByTestId('incoming-join-requests');
    await expect(incomingRequests).toContainText(guestUsername);
    await incomingRequests.getByRole('button', { name: 'Approve' }).click();
    await expect(pageB.getByTestId('lobby-screen')).toBeVisible();

    // 2. Both players toggle Ready / Not Ready and see synchronized readiness
    await pageA.getByTestId('ready-toggle-btn').click();
    await expect(pageA.getByTestId('ready-toggle-btn')).toHaveText(
      'Cancel Ready',
    );
    await expect(pageB.getByTestId('player-slot-1')).toContainText('✓ Ready');

    await pageB.getByTestId('ready-toggle-btn').click();
    await expect(pageA.getByTestId('player-slot-2')).toContainText('✓ Ready');
    await expect(pageA.getByTestId('ready-bar')).toContainText(
      'Both players are ready!',
    );
    await expect(pageB.getByTestId('ready-bar')).toContainText(
      'Both players are ready!',
    );

    await pageB.getByTestId('ready-toggle-btn').click();
    await expect(pageA.getByTestId('player-slot-2')).toContainText('Not Ready');

    // 3. Both players exchange live lobby chat messages
    const chatPanelA = pageA.getByTestId('lobby-chat-panel');
    const chatPanelB = pageB.getByTestId('lobby-chat-panel');
    await expect(chatPanelA).toBeVisible();
    await expect(chatPanelB).toBeVisible();

    // Empty message cannot be sent (Send button disabled)
    await expect(
      chatPanelA.getByRole('button', { name: 'Send' }),
    ).toBeDisabled();

    await chatPanelA.getByLabel('Lobby chat message').fill('Hey! Ready?');
    await chatPanelA.getByRole('button', { name: 'Send' }).click();

    await expect(pageB.getByTestId('lobby-chat-messages')).toContainText(
      'Hey! Ready?',
    );
    await expect(pageB.getByTestId('lobby-chat-messages')).toContainText(
      hostUsername,
    );

    await chatPanelB.getByLabel('Lobby chat message').fill('Almost ready!');
    await chatPanelB.getByRole('button', { name: 'Send' }).click();

    await expect(pageA.getByTestId('lobby-chat-messages')).toContainText(
      'Almost ready!',
    );

    // 4. Rapid spam within 3s shows rate-limit error feedback
    await chatPanelB.getByLabel('Lobby chat message').fill('Spam message');
    await chatPanelB.getByRole('button', { name: 'Send' }).click();
    await expect(chatPanelB.getByRole('alert')).toBeVisible();

    expect(pageErrors).toEqual([]);

    await contextA.close();
    await contextB.close();
  });
});

test.describe('M1.8 Reports & lobby edge cases', () => {
  test('submits a private chat report to PostgreSQL and rejects invalidated room codes', async ({
    browser,
  }) => {
    const suffix = Date.now().toString().slice(-5);
    const hostUsername = `RepHost_${suffix}`;
    const guestUsername = `RepGuest_${suffix}`;

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    const pageErrors: string[] = [];
    pageA.on('pageerror', (err) => pageErrors.push(`A: ${err.message}`));
    pageB.on('pageerror', (err) => pageErrors.push(`B: ${err.message}`));

    // 1. Host creates room and regenerates code; old code is rejected
    await pageA.goto('/');
    await pageA.getByLabel('Username').fill(hostUsername);
    await pageA.getByRole('button', { name: 'Brush' }).click();
    await pageA.getByRole('button', { name: 'Continue as Guest' }).click();
    await pageA.getByRole('button', { name: 'Create Room' }).click();

    await expect(pageA.getByTestId('lobby-screen')).toBeVisible();
    const oldCode =
      (await pageA.getByTestId('room-code').textContent())?.trim() ?? '';
    await pageA.getByRole('button', { name: 'Regenerate Code' }).click();
    await expect(pageA.getByTestId('room-code')).not.toHaveText(oldCode);
    const newCode =
      (await pageA.getByTestId('room-code').textContent())?.trim() ?? '';

    await pageB.goto('/');
    await pageB.getByLabel('Username').fill(guestUsername);
    await pageB.getByRole('button', { name: 'Palette' }).click();
    await pageB.getByRole('button', { name: 'Continue as Guest' }).click();

    await pageB.getByLabel('Room Code').fill(oldCode);
    await pageB.getByRole('button', { name: 'Request to Join' }).click();
    await expect(pageB.getByRole('alert')).toContainText('Room not found');

    // 2. Guest joins with regenerated code
    await pageB.getByLabel('Room Code').fill(newCode);
    await pageB.getByRole('button', { name: 'Request to Join' }).click();

    const incomingRequests = pageA.getByTestId('incoming-join-requests');
    await expect(incomingRequests).toContainText(guestUsername);
    await incomingRequests.getByRole('button', { name: 'Approve' }).click();
    await expect(pageB.getByTestId('lobby-screen')).toBeVisible();

    // 3. Host sends a chat message; Guest privately reports it
    const chatA = pageA.getByTestId('lobby-chat-panel');
    const chatB = pageB.getByTestId('lobby-chat-panel');

    await chatA.getByLabel('Lobby chat message').fill('Watch out!');
    await chatA.getByRole('button', { name: 'Send' }).click();
    await expect(pageB.getByTestId('lobby-chat-messages')).toContainText(
      'Watch out!',
    );

    await chatB
      .getByRole('button', { name: `Report message from ${hostUsername}` })
      .click();
    await chatB.getByLabel('Report reason').selectOption('spam');
    await chatB.getByRole('button', { name: 'Submit Report' }).click();

    await expect(chatB.getByRole('status')).toContainText(
      'Report submitted privately.',
    );
    await expect(chatB.getByTestId('lobby-chat-messages')).toContainText(
      'Reported',
    );
    await expect(
      chatB.getByRole('button', {
        name: `Report message from ${hostUsername}`,
      }),
    ).toHaveCount(0);

    // Host receives no notification/exposure of the private report
    await expect(chatA.getByTestId('lobby-chat-messages')).not.toContainText(
      'Reported',
    );

    expect(pageErrors).toEqual([]);

    await contextA.close();
    await contextB.close();
  });
});
