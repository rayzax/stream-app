import { defineConfig, devices } from '@playwright/test';

// Standalone config for the fully-mocked UI specs (*.mock.spec.ts): starts the
// Vite dev server itself and the specs intercept every /api/** call, so no
// backend or secrets are needed.
//   npx playwright test -c playwright.mock.config.ts
// (SHOTS=1 additionally writes screenshots to docs/ui-upgrade/mobile-v2/.)
const PORT = Number(process.env.MOCK_PORT ?? 5199);

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.mock.spec.ts',
  timeout: 30_000,
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${PORT}`,
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npm run dev -w stream-web -- --config vite.config.ts --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
