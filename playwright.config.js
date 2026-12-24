import { defineConfig, devices } from '@playwright/test';
import { GUARD_PORT } from './tests/network-guard.js';

// Playwright's WebKit on Linux sometimes refuses an intact video, or never answers, and plays
// it on the next try. Only WebKit is retried, in a fresh browser, and a retry shows as "flaky".
const webkitRetries = process.env.CI ? 2 : 0;

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/network-guard.js',
  fullyParallel: false,
  retries: 0,
  timeout: 45000,
  expect: { timeout: 10000 },
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure',
    proxy: { server: `http://127.0.0.1:${GUARD_PORT}`, bypass: '127.0.0.1' },
    ignoreHTTPSErrors: true,
    storageState: { cookies: [], origins: [
    { origin: 'http://127.0.0.1:4173', localStorage: [
      { name: 'grab-attribution', value: 'off' },
      // GRAB_DESIGN=retro runs the whole suite in the Retro design.
      ...(process.env.GRAB_DESIGN === 'retro' ? [{ name: 'grab-design', value: 'retro' }] : []),
    ] },
  ] } },
  projects: [
    { name: 'chromium-desktop', use: { ...devices['Desktop Chrome'], browserName: 'chromium' } },
    { name: 'firefox-desktop', use: { ...devices['Desktop Firefox'], browserName: 'firefox' } },
    { name: 'webkit-desktop', retries: webkitRetries, use: { ...devices['Desktop Safari'], browserName: 'webkit' } },
    { name: 'webkit-mobile-emulation', retries: webkitRetries, use: { ...devices['iPhone 16'], browserName: 'webkit' } },
  ],
  webServer: {
    command: 'npm run test:serve',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 10000,
  },
});
