import { defineConfig, devices } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Starts its own API (port 3100, database taskflow_e2e, Redis DB 1) and web
 * dev server (port 5174), so tests never touch development data and do not
 * collide with `npm run dev`. Email is read from Mailpit (http://localhost:8025).
 * Uses the locally installed Google Chrome via `channel: 'chrome'`; set
 * PW_CHANNEL= to use Playwright's bundled Chromium instead.
 */
const channel = process.env.PW_CHANNEL ?? 'chrome';

const apiEnvFile = join(dirname(fileURLToPath(import.meta.url)), '../api/.env');
const apiEnv: Record<string, string> = {};
if (existsSync(apiEnvFile)) {
  for (const line of readFileSync(apiEnvFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) apiEnv[m[1]] = m[2];
  }
}
const devDb = process.env.DATABASE_URL ?? apiEnv.DATABASE_URL ?? 'postgresql://localhost:5432/taskflow';
const e2eDb = process.env.E2E_DATABASE_URL ?? (() => {
  const u = new URL(devDb);
  u.pathname = '/taskflow_e2e';
  return u.toString();
})();
const redis = new URL(process.env.REDIS_URL || apiEnv.REDIS_URL || 'redis://localhost:6379');
redis.pathname = '/1';

const API_PORT = 3100;
const WEB_PORT = 5174;
const WEB_URL = `http://localhost:${WEB_PORT}`;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: WEB_URL,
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
    {
      command: 'node scripts/ensure-db.mjs && npx prisma migrate deploy && npm run build && node dist/main',
      cwd: '../api',
      url: `http://localhost:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
      env: {
        ...apiEnv,
        NODE_ENV: 'development',
        PORT: String(API_PORT),
        DATABASE_URL: e2eDb,
        REDIS_URL: redis.toString(),
        WEB_ORIGIN: WEB_URL,
        APP_URL: WEB_URL,
        UPLOAD_DIR: join(tmpdir(), 'taskflow-e2e-uploads'),
        // Tests sign in many fresh users from one IP and post webhooks to a local receiver.
        THROTTLE_DISABLED: 'true',
        WEBHOOK_ALLOW_PRIVATE: 'true',
      },
    },
    {
      command: `npx vite --port ${WEB_PORT} --strictPort`,
      url: WEB_URL,
      reuseExistingServer: false,
      env: { API_PROXY_TARGET: `http://localhost:${API_PORT}` },
    },
  ],
});
