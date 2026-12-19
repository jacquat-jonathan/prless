import { defineConfig } from '@playwright/test';

// No run may open a real browser window from prless; the specs drive Playwright's own browser.
process.env.PRLESS_NO_OPEN = '1';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
});
