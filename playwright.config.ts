import { defineConfig } from '@playwright/test';

// The trial sitting creates accounts and votes, so it runs only against a local,
// throwaway Supabase (see .github/workflows/e2e.yml) - never the linked project.
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) {
  throw new Error('E2E wymaga lokalnej bazy: NEXT_PUBLIC_SUPABASE_URL musi wskazywać 127.0.0.1 lub localhost.');
}

export default defineConfig({
  testDir: 'e2e',
  timeout: 240_000,
  expect: { timeout: 15_000 },
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:3000',
    locale: 'pl-PL',
    timezoneId: 'Europe/Warsaw',
    serviceWorkers: 'block',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
  },
  webServer: { command: 'npx next start -p 3000', url: 'http://localhost:3000/login', reuseExistingServer: false },
});
