// Real deployment checks (see playwright.deployed.config.ts). Never prints configuration values.
import { expect, test } from '@playwright/test';

const productionUrl = process.env['NAQSH_E2E_PRODUCTION_URL'];
const previewUrl = process.env['NAQSH_E2E_PREVIEW_URL'];
const previewBypass = process.env['NAQSH_E2E_PREVIEW_BYPASS'];

test.describe('Production deployment', () => {
  test.skip(productionUrl === undefined, 'NAQSH_E2E_PRODUCTION_URL not set');

  test('the rewrite reaches /api/health on Railway', async ({ request }) => {
    const response = await request.get(new URL('/api/health', productionUrl).toString());
    expect(response.headers()['x-naqsh-api-proxy']).toBeUndefined(); // not refused by the proxy
    expect(response.status()).toBe(200);
  });

  test('the home page is public (no Vercel login) and right-to-left', async ({ page }) => {
    const response = await page.goto(productionUrl ?? '/');
    expect(response?.url()).not.toMatch(/vercel\.com\/login|sso-api/);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  });
});

test.describe('Preview deployment', () => {
  test.skip(previewUrl === undefined, 'NAQSH_E2E_PREVIEW_URL not set');

  test('/api/* is refused by the proxy and never reaches Railway', async ({ request }) => {
    const headers: Record<string, string> =
      previewBypass === undefined ? {} : { 'x-vercel-protection-bypass': previewBypass };
    const response = await request.get(new URL('/api/health', previewUrl).toString(), { headers });
    if (previewBypass === undefined) {
      // Behind Vercel Deployment Protection: the request does not even reach the app.
      expect([401, 403]).toContain(response.status());
    } else {
      expect(response.status()).toBe(503);
      expect(response.headers()['x-naqsh-api-proxy']).toBe('disabled');
    }
  });
});
