import { expect, test } from '@playwright/test';

test.describe('Guest identity and session lifecycle', () => {
  test('creates a guest, persists preferences without tokens, restores across reload, and isolates contexts', async ({
    browser,
  }) => {
    const contextA = await browser.newContext();
    const pageA = await contextA.newPage();

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    pageA.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    pageA.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await pageA.goto('/');

    // 1. Invalid username rejection (client-side validation)
    const usernameInput = pageA.getByLabel('Username');
    await usernameInput.fill('ab');
    await pageA.getByRole('button', { name: 'Continue as Guest' }).click();
    await expect(pageA.getByRole('alert')).toContainText('3-16 characters');

    // 2. Avatar selection & new guest creation
    const uniqueUsername = `Artist_${Date.now().toString().slice(-5)}`;
    await usernameInput.fill(uniqueUsername);
    await pageA.getByRole('button', { name: 'Palette' }).click();
    await expect(
      pageA.getByRole('button', { name: 'Palette' }),
    ).toHaveAttribute('aria-pressed', 'true');

    await pageA.getByRole('button', { name: 'Continue as Guest' }).click();

    const profile = pageA.getByTestId('guest-profile');
    await expect(profile).toBeVisible();
    await expect(profile).toContainText(uniqueUsername);
    await expect(profile).toContainText('Avatar: Palette');

    // 3. Verify HttpOnly cookie is set and not exposed to document.cookie or localStorage
    const cookies = await contextA.cookies();
    const sessionCookie = cookies.find((c) => c.name === 'db_guest_session');
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie?.httpOnly).toBe(true);

    const clientStorage = await pageA.evaluate(() => ({
      documentCookie: document.cookie,
      rawPrefs: window.localStorage.getItem('draw-battle:guest-preferences'),
    }));
    expect(clientStorage.documentCookie).not.toContain('db_guest_session');
    expect(JSON.parse(clientStorage.rawPrefs ?? '{}')).toEqual({
      username: uniqueUsername,
      avatar: 'palette',
    });

    // 4. Session restoration after page reload
    await pageA.reload();
    await expect(pageA.getByTestId('guest-profile')).toBeVisible();
    await expect(pageA.getByTestId('guest-profile')).toContainText(
      uniqueUsername,
    );
    await expect(pageA.getByTestId('guest-profile')).toContainText(
      'Avatar: Palette',
    );

    // 5. Independent browser context has an isolated session (no guest restored)
    const contextB = await browser.newContext();
    const pageB = await contextB.newPage();
    await pageB.goto('/');
    await expect(pageB.getByLabel('Username')).toBeVisible();
    await expect(pageB.getByTestId('guest-profile')).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);

    await contextB.close();
    await contextA.close();
  });

  test('handles missing/invalid session cookies gracefully without crashing', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: 'db_guest_session',
        value: 'invalid-session-token-value',
        url: 'http://localhost:5173',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);

    const page = await context.newPage();
    const sessionResponsePromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/guest/session') &&
        res.request().method() === 'GET',
    );
    await page.goto('/');
    await sessionResponsePromise;

    // Falls back to guest entry form and clears the invalid cookie
    await expect(page.getByLabel('Username')).toBeVisible();
    await expect
      .poll(async () => {
        const cookiesAfter = await context.cookies();
        return cookiesAfter.find((c) => c.name === 'db_guest_session');
      })
      .toBeUndefined();

    await context.close();
  });

  test('displays a clear error alert when POST /api/guest fails', async ({
    page,
  }) => {
    await page.route('**/api/guest', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Simulated server failure',
          },
        }),
      });
    });

    await page.goto('/');
    await page.getByLabel('Username').fill('Valid_Player');
    await page.getByRole('button', { name: 'Continue as Guest' }).click();

    await expect(page.getByRole('alert')).toContainText(
      'Simulated server failure',
    );
  });
});
