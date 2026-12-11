import { defineConfig, devices } from '@playwright/test';

/**
 * Runs against the dev servers (reused if already running). Uses the locally installed
 * Google Chrome via `channel: 'chrome'`; set PW_CHANNEL= to use Playwright's bundled Chromium instead.
 */
const channel = process.env.PW_CHANNEL ?? 'chrome';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    locale: 'vi-VN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...(channel ? { channel } : {}),
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}) }, testIgnore: /responsive/ },
    {
      name: 'tablet',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 }, hasTouch: true, ...(channel ? { channel } : {}) },
      testMatch: /responsive/,
    },
    {
      name: 'phone',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: false, ...(channel ? { channel } : {}) },
      testMatch: /responsive/,
    },
  ],
  webServer: [
    { command: 'npm run build && npm run start', cwd: '../api', url: 'http://localhost:3000/api/health', reuseExistingServer: true, timeout: 120_000 },
    { command: 'npm run dev', url: 'http://localhost:5173', reuseExistingServer: true },
  ],
});
