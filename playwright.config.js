import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  retries: 0,
  timeout: 45000,
  expect: { timeout: 10000 },
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure', storageState: { cookies: [], origins: [
    { origin: 'http://127.0.0.1:4173', localStorage: [
      { name: 'grab-attribution', value: 'off' },
      // GRAB_DESIGN=retro runs the whole suite in the Retro design.
      ...(process.env.GRAB_DESIGN === 'retro' ? [{ name: 'grab-design', value: 'retro' }] : []),
    ] },
  ] } },
  projects: [
    { name: 'chromium-desktop', use: { ...devices['Desktop Chrome'], browserName: 'chromium' } },
    { name: 'firefox-desktop', use: { ...devices['Desktop Firefox'], browserName: 'firefox' } },
    { name: 'webkit-desktop', use: { ...devices['Desktop Safari'], browserName: 'webkit' } },
    { name: 'webkit-mobile-emulation', use: { ...devices['iPhone 16'], browserName: 'webkit' } },
  ],
  webServer: {
    command: 'npm run test:serve',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 10000,
  },
});
