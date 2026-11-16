// Production mode (VERCEL_ENV=production): the same-origin rewrite forwards /api/* to the
// upstream with the secret header added server-side (spec §14.4, ND-20).
import { expect, test } from '@playwright/test';

import { E2E_ORIGIN_SECRET, STUB_ORIGIN } from './support/constants.mjs';
import { resetStub, stubLog } from './support/stub';

test.beforeEach(async ({ request }) => {
  await resetStub(request);
});

test('GET /api/health is forwarded to the upstream with the secret header', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });

  const [entry] = await stubLog(request);
  expect(entry).toMatchObject({ method: 'GET', path: '/api/health', secretOk: true });
});

test('the secret never reaches the browser', async ({ request }) => {
  const response = await request.get('/api/health');
  for (const { name, value } of response.headersArray()) {
    expect(value, `response header ${name}`).not.toContain(E2E_ORIGIN_SECRET);
  }
  expect(await response.text()).not.toContain(E2E_ORIGIN_SECRET);

  // Pages rendered while the secret is configured, and every script they load.
  for (const path of ['/', '/does-not-exist']) {
    const page = await request.get(path);
    for (const { name, value } of page.headersArray()) {
      expect(value, `${path} response header ${name}`).not.toContain(E2E_ORIGIN_SECRET);
    }
    const html = await page.text();
    expect(html).not.toContain(E2E_ORIGIN_SECRET);
    for (const [, src] of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
      const script = await request.get(src ?? '');
      expect(await script.text(), src).not.toContain(E2E_ORIGIN_SECRET);
    }
  }
});

test('a client-supplied X-Origin-Secret is replaced, not forwarded', async ({ request }) => {
  await request.get('/api/health', { headers: { 'x-origin-secret': 'spoofed-by-client' } });
  const [entry] = await stubLog(request);
  expect(entry?.secretSeen).toEqual(['<configured>']);
  expect(entry?.secretOk).toBe(true);
});

test('client-chosen Host, forwarding and correlation headers never reach the upstream (M1)', async ({
  request,
}) => {
  const response = await request.post('/api/__e2e/mutation', {
    data: { a: 1 },
    headers: {
      host: 'attacker.example',
      'x-forwarded-for': '6.6.6.6',
      'x-forwarded-host': 'attacker.example',
      forwarded: 'for=6.6.6.6;host=attacker.example',
      'x-correlation-id': 'chosen-by-client',
      'x-origin-secret': 'spoofed-by-client',
      'x-csrf-token': 'e2e-csrf-token-0123456789',
      cookie: 'naqsh_e2e_session=s-e2e',
    },
  });
  expect(response.status()).toBe(200);

  const [entry] = await stubLog(request);
  // Host comes from the configured upstream origin (the rewrite target), not from the client.
  expect(entry?.host).toBe(STUB_ORIGIN.replace('http://', ''));
  expect(entry?.secretSeen).toEqual(['<configured>']);
  // Cookie and CSRF token still pass (the application headers are on the allowlist).
  expect(entry).toMatchObject({
    csrf: 'e2e-csrf-token-0123456789',
    cookie: 'naqsh_e2e_session=s-e2e',
  });
  // No client address reaches the API from a client-supplied header. (On Vercel, Production adds
  // the platform's own x-real-ip value; that path needs the real deployment to verify.)
  expect(entry?.forwarding['x-forwarded-for']).toBeNull();
  expect(entry?.forwarding['x-real-ip']).toBeNull();
  expect(entry?.forwarding['forwarded']).toBeNull();
  expect(entry?.forwarding['x-correlation-id']).toBeNull();
  expect(entry?.forwarding['x-forwarded-host'] ?? '').not.toContain('attacker');
});

test('query strings and methods pass through; unknown routes return the uniform error', async ({
  request,
}) => {
  const response = await request.get('/api/does-not-exist?x=1');
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  const [entry] = await stubLog(request);
  expect(entry?.path).toBe('/api/does-not-exist?x=1');
});

test('the shell signs in through the rewrite: first-party HttpOnly cookie, user shown', async ({
  page,
  context,
}) => {
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  await expect(page.getByTestId('welcome')).toHaveText('مرحبًا، مستخدم الاختبار');
  await expect(page.getByTestId('user-menu-trigger')).toContainText('مستخدم الاختبار');

  const cookies = await context.cookies();
  const session = cookies.find((cookie) => cookie.name === 'naqsh_e2e_session');
  expect(session).toMatchObject({
    domain: '127.0.0.1',
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
  });

  // The browser only ever talked to its own origin; the upstream saw the secret on every call.
  const log = await stubLog(page.request);
  expect(log.length).toBeGreaterThan(0);
  expect(log.every((entry) => entry.secretOk)).toBe(true);
});

test('pages carry a nonce-based CSP and the security headers', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  const response = await page.goto('/');
  const headers = response?.headers() ?? {};
  const csp = headers['content-security-policy'] ?? '';
  expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain('unsafe-eval');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['x-powered-by']).toBeUndefined();

  // Hydrated and interactive under the CSP: the user menu opens.
  await page.getByTestId('user-menu-trigger').click();
  await expect(page.getByTestId('user-menu')).toBeVisible();
  expect(violations).toEqual([]);
});

test('the component gallery is not served in Production', async ({ page }) => {
  const response = await page.goto('/dev/ui-gallery');
  expect(response?.status()).toBe(404);
});
