import { defineConfig } from '@playwright/test';
const testOrigin = `http://localhost:${process.env.RC_E2E_PORT || '4080'}`;
export default defineConfig({
  testDir: 'tests/e2e',
  // Keep Playwright's wiped artifact directory separate from scripts/validate-phase.sh,
  // which stores its step logs in test-results/validate-<phase>.
  outputDir: 'test-results/playwright',
  timeout: 30000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: testOrigin,
    browserName: 'chromium',
    launchOptions: {
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--no-sandbox', '--use-fake-device-for-media-stream'],
    },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node --import tsx scripts/e2e-server.ts',
    url: `${testOrigin}/health`,
    reuseExistingServer: false,
    timeout: 30000,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
});
