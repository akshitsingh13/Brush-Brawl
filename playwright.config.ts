import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: 3,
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
      command: 'node tests/e2e/mock-ai-server.mjs',
      url: 'http://127.0.0.1:4010/health',
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'npm run -w @draw-battle/server start',
      url: 'http://localhost:3001/health',
      env: {
        PORT: '3001',
        CLIENT_ORIGIN: 'http://localhost:5173',
        AI_PROVIDER: 'nvidia',
        NVIDIA_API_KEY: 'e2e-mock-key',
        NVIDIA_BASE_URL: 'http://127.0.0.1:4010/v1',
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
