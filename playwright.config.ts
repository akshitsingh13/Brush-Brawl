import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'npm run -w @draw-battle/server start',
      url: 'http://localhost:3001/health',
      env: {
        PORT: '3001',
        CLIENT_ORIGIN: 'http://localhost:5173',
      },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'npm run -w @draw-battle/client dev -- --port 5173 --strictPort',
      url: 'http://localhost:5173',
      reuseExistingServer: !process.env.CI,
    },
  ],
});
