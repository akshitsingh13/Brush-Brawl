import { expect, test } from '@playwright/test';

test('renders Draw Battle client shell without browser errors', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  page.on('pageerror', (error) => {
    pageErrors.push(error.message);
  });

  await page.goto('/');

  await expect(page).toHaveTitle('Draw Battle');
  await expect(page.getByRole('main')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Draw Battle' }),
  ).toBeVisible();
  await expect(page.getByText('Draw Battle · Guest Entry')).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('renders dev-only M2 Drawing Engine Playground at /?dev=draw and links back to app', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  page.on('pageerror', (error) => {
    pageErrors.push(error.message);
  });

  await page.goto('/?dev=draw');

  await expect(
    page.getByRole('heading', { name: 'M2 Drawing Engine Playground' }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to App' })).toHaveAttribute(
    'href',
    '/',
  );
  await expect(page.locator('canvas')).toBeVisible();

  await page.getByRole('link', { name: 'Back to App' }).click();
  await expect(
    page.getByRole('heading', { name: 'Draw Battle' }),
  ).toBeVisible();
  await expect(page.getByText('Draw Battle · Guest Entry')).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
