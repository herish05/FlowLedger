import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against a running stack (API :4000, web :3000 by default).
 * Uses the system Google Chrome (channel "chrome"), so no browser download is needed.
 * One worker: the machine and the shared dev database are small.
 */
export default defineConfig({
  testDir: './tests',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    channel: 'chrome',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-IN',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    { name: 'mobile', dependencies: ['setup'], use: { ...devices['Pixel 7'], channel: 'chrome', storageState: '.auth/state.json' } },
    { name: 'desktop', dependencies: ['setup'], use: { viewport: { width: 1366, height: 860 }, channel: 'chrome', storageState: '.auth/state.json' } },
  ],
});
