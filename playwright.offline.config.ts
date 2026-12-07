import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/offline', outputDir: './test-results/offline', fullyParallel: false, workers: 1, timeout: 60000,
  expect: { timeout: 15000 },
  use: { baseURL: 'http://127.0.0.1:5175', headless: true, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: {
    command: 'node scripts/serve-offline-test.mjs', url: 'http://127.0.0.1:5175', timeout: 180000, reuseExistingServer: false,
    env: { VITE_SUPABASE_URL: 'https://offline-test.supabase.co', VITE_SUPABASE_ANON_KEY: 'sb_publishable_test_only' },
  },
});
