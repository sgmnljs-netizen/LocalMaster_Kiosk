import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.KIOSK_PORT || '5189';
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    viewport: { width: 1080, height: 1920 },
  },
  projects: [
    {
      name: 'kiosk-portrait',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1080, height: 1920 },
      },
    },
  ],
  webServer: {
    command: `VITE_PORT=${PORT} npm run dev`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 60000,
  },
});
