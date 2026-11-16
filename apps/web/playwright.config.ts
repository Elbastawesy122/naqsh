// Playwright smoke tests (F4; spec §21.1 E2E). Runs against the real production build:
//
//   pnpm --filter @naqsh/web build && pnpm --filter @naqsh/web test:e2e
//
// Three `next start` servers from that one build, each in a different deployment mode, plus a
// stub upstream API that stands in for Railway:
//   production (VERCEL_ENV=production): /api/* is forwarded with the secret header
//   preview    (VERCEL_ENV=preview, same variables leaked in): /api/* must NOT be forwarded
//   local      (no Vercel variables): local development mode; RTL gallery and client flows
//
// The real Vercel -> Railway path is checked separately by playwright.deployed.config.ts.
import { defineConfig, devices } from '@playwright/test';

import { E2E_ORIGIN_SECRET, PORTS, STUB_ORIGIN, STUB_PORT } from './e2e/support/constants.mjs';

const isCI = process.env['CI'] !== undefined;
// Locally, an installed Chrome can be used instead of downloading Playwright's Chromium:
// NAQSH_E2E_BROWSER_CHANNEL=chrome
const channel = process.env['NAQSH_E2E_BROWSER_CHANNEL'];

const nextServer = (mode: keyof typeof PORTS, env: Record<string, string>) => ({
  command: `pnpm exec next start --port ${String(PORTS[mode])} --hostname 127.0.0.1`,
  url: `http://127.0.0.1:${String(PORTS[mode])}/`,
  reuseExistingServer: false,
  timeout: 120_000,
  stdout: 'ignore' as const,
  stderr: 'pipe' as const,
  env: {
    // Neutralise anything inherited from the shell, then set this mode's variables.
    VERCEL: '',
    VERCEL_URL: '',
    VERCEL_ENV: '',
    NAQSH_API_ORIGIN: STUB_ORIGIN,
    NAQSH_ORIGIN_SECRET: E2E_ORIGIN_SECRET,
    NEXT_TELEMETRY_DISABLED: '1',
    ...env,
  },
});

export default defineConfig({
  testDir: './e2e',
  testIgnore: ['**/deployed.spec.ts'],
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    ...devices['Desktop Chrome'],
    ...(channel === undefined ? {} : { channel }),
    locale: 'ar-SA',
    timezoneId: 'Asia/Riyadh',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'production',
      testMatch: 'production.spec.ts',
      use: { baseURL: `http://127.0.0.1:${String(PORTS.production)}` },
    },
    {
      name: 'preview',
      testMatch: 'preview.spec.ts',
      use: { baseURL: `http://127.0.0.1:${String(PORTS.preview)}` },
    },
    {
      name: 'local',
      testMatch: 'local.spec.ts',
      use: { baseURL: `http://127.0.0.1:${String(PORTS.local)}` },
    },
  ],
  webServer: [
    {
      command: 'node e2e/support/stub-api.mjs',
      url: `${STUB_ORIGIN}/__stub/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: 'ignore',
      env: { STUB_PORT: String(STUB_PORT) },
    },
    // VERCEL_ENV alone selects the mode (resolveApiProxy treats it as "on Vercel"); VERCEL=1 is
    // not set because it changes Next.js runtime behaviour outside Vercel.
    nextServer('production', { VERCEL_ENV: 'production' }),
    nextServer('preview', { VERCEL_ENV: 'preview' }),
    nextServer('local', {}),
  ],
});
