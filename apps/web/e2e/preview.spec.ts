// Preview mode (VERCEL_ENV=preview, with the API variables deliberately present): the rewrite must
// not forward anything (spec §18.2 ND-32, T-13). The upstream must see zero requests.
import { expect, test } from '@playwright/test';

import { resetStub, stubLog } from './support/stub';

test.beforeEach(async ({ request }) => {
  await resetStub(request);
});

test('/api/* answers 503 locally and never reaches the upstream', async ({ request }) => {
  const probe = `/api/__e2e/preview-probe-${String(Date.now())}`;
  for (const path of ['/api/health', probe]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(503);
    expect(response.headers()['x-naqsh-api-proxy']).toBe('disabled');
    expect(await response.json()).toMatchObject({ error: { code: 'UNAVAILABLE' } });
  }
  const write = await request.post('/api/requests', { data: {} });
  expect(write.status()).toBe(503);

  expect(await stubLog(request)).toEqual([]);
});

test('the shell still renders and explains that the service is unavailable', async ({
  page,
  request,
}) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByTestId('session-unavailable')).toBeVisible();
  await expect(page.getByTestId('session-unavailable')).toContainText('الخدمة غير متاحة حاليًا');
  expect(await stubLog(request)).toEqual([]);
});
