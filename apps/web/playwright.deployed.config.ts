// Post-deployment smoke check against real Vercel URLs (F4 acceptance: "the rewrite reaches
// /api/health on Railway; Preview does not reach the API"). Opt-in, no local servers:
//
//   NAQSH_E2E_PRODUCTION_URL=https://<project>.vercel.app \
//   NAQSH_E2E_PREVIEW_URL=https://<preview>.vercel.app \
//   NAQSH_E2E_PREVIEW_BYPASS=<protection bypass token, optional> \
//   pnpm --filter @naqsh/web test:e2e:deployed
//
// Each test is skipped when its URL is not provided.
import { defineConfig, devices } from '@playwright/test';

const channel = process.env['NAQSH_E2E_BROWSER_CHANNEL'];

export default defineConfig({
  testDir: './e2e',
  testMatch: 'deployed.spec.ts',
  outputDir: './test-results/deployed',
  workers: 1,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    ...(channel === undefined ? {} : { channel }),
    locale: 'ar-SA',
    timezoneId: 'Asia/Riyadh',
  },
});
