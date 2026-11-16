// Local mode: RTL layout and shared components (T-10), plus the API client flows (cookies, CSRF,
// error conversion, re-authentication) against the stub upstream. Screenshots are attached to the
// report and written to test-results/ for visual review.
import { expect, test, type Locator, type Page } from '@playwright/test';

import { resetStub, stubLog } from './support/stub';

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (result === null) throw new Error('element is not visible');
  return result;
}

async function snap(page: Page, name: string, fullPage = true) {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage });
  await test.info().attach(name, { path, contentType: 'image/png' });
}

test.beforeEach(async ({ request }) => {
  await resetStub(request);
});

test.describe('RTL layout', () => {
  test('document is Arabic, right-to-left, with the Arabic font', async ({ page }) => {
    await page.goto('/dev/ui-gallery');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.evaluate(() => document.fonts.ready);
    const family = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
    expect(family).toMatch(/IBM Plex Sans Arabic/i);
    const loaded = await page.evaluate(() =>
      document.fonts.check('16px "IBM Plex Sans Arabic"', 'نقش'),
    );
    expect(loaded).toBe(true);
    await snap(page, 'rtl-ui-gallery-desktop');
  });

  test('shell: sidebar at the inline start (right), coming-soon modules not linked', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('welcome')).toHaveText('مرحبًا، مستخدم الاختبار');
    const sidebar = await box(page.getByTestId('sidebar'));
    const main = await box(page.locator('main'));
    expect(sidebar.x).toBeGreaterThan(main.x); // sidebar is to the right of the content
    expect(Math.round(sidebar.x + sidebar.width)).toBe(1280);

    const nav = page.getByRole('navigation', { name: 'التنقل الرئيسي' });
    await expect(nav.getByRole('link', { name: 'الرئيسية' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // Requester + PM roles: requests is linked (B1); approvals is listed but not linked yet (C1);
    // review flags (Finance) and audit are hidden.
    await expect(nav.getByRole('link', { name: 'طلبات الشراء' })).toHaveAttribute(
      'href',
      '/requests',
    );
    await expect(nav.getByRole('link', { name: 'تنبيهات المراجعة' })).toHaveCount(0);
    await expect(nav.locator('[data-module="approvals"]')).toContainText('قريبًا');
    await expect(nav.locator('[data-module="approvals"] a')).toHaveCount(0);
    await expect(nav.locator('[data-module="audit"]')).toHaveCount(0);
    await snap(page, 'rtl-shell-desktop', false);
  });

  test('mobile: the navigation sheet opens from the right', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByTestId('sidebar')).toBeHidden();
    await page.getByRole('button', { name: 'فتح القائمة' }).click();
    const sheet = await box(page.getByTestId('mobile-nav'));
    expect(Math.round(sheet.x + sheet.width)).toBe(390);
    expect(sheet.x).toBeGreaterThan(0);
    await snap(page, 'rtl-shell-mobile-nav', false);
  });

  test('table: first column at the right, numeric column aligned to the end', async ({ page }) => {
    await page.goto('/dev/ui-gallery');
    const table = page.getByTestId('sample-table');
    const headers = table.locator('th');
    const first = await box(headers.nth(0));
    const second = await box(headers.nth(1));
    expect(first.x).toBeGreaterThan(second.x);
    await expect(headers.nth(0)).toHaveCSS('text-align', 'start');
    const amountCell = table.locator('tbody tr').first().locator('td').nth(4);
    await expect(amountCell).toHaveCSS('text-align', 'end');

    // Sorting and pagination work and are announced.
    await headers.nth(0).getByRole('button').click();
    await expect(headers.nth(0)).toHaveAttribute('aria-sort', 'ascending');
    await expect(table.locator('tbody tr').first()).toContainText('PR-2026-00001');
    await table.getByRole('button', { name: 'التالي' }).click();
    await expect(table.getByText('صفحة 2 من 2')).toBeVisible();
    await snap(page, 'rtl-table', false);
  });

  test('badges, amounts and dates render in Arabic', async ({ page }) => {
    await page.goto('/dev/ui-gallery');
    await expect(page.getByTestId('status-badges')).toContainText('بانتظار الاعتماد');
    await expect(page.getByTestId('exception-badges')).toContainText('اعتماد بالإنابة');
    await expect(page.getByTestId('exception-badges')).toContainText('مجمّد: المورد موقوف');
    const amount = page.getByTestId('amount-sample');
    await expect(amount).toContainText('1,234,567.50');
    await expect(amount).toContainText('ر.س');
    // 09:30Z is 12:30 in Riyadh; Gregorian month name, Latin digits.
    await expect(page.getByTestId('date-sample')).toContainText('نوفمبر');
    await expect(page.getByTestId('date-sample')).toContainText('12:30');
  });

  test('dialog: close button at the inline end (left), text right-aligned', async ({ page }) => {
    await page.goto('/dev/ui-gallery');
    await page.getByTestId('open-dialog').click();
    const dialog = page.getByTestId('sample-dialog');
    await expect(dialog).toBeVisible();
    const frame = await box(dialog);
    const close = await box(dialog.getByRole('button', { name: 'إغلاق' }));
    expect(close.x + close.width / 2).toBeLessThan(frame.x + frame.width / 2);
    const title = await box(dialog.getByRole('heading', { name: 'عنوان النافذة' }));
    expect(Math.round(title.x + title.width)).toBeGreaterThan(frame.x + frame.width - 40);
    await snap(page, 'rtl-dialog', false);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('sheet, dropdown and select open on the right side', async ({ page }) => {
    await page.goto('/dev/ui-gallery');
    const viewport = page.viewportSize();
    if (viewport === null) throw new Error('no viewport');

    await page.getByTestId('open-sheet').click();
    const sheet = await box(page.getByTestId('sample-sheet'));
    expect(Math.round(sheet.x + sheet.width)).toBe(viewport.width);
    await page.keyboard.press('Escape');

    const trigger = await box(page.getByTestId('open-menu'));
    await page.getByTestId('open-menu').click();
    const menu = await box(page.getByTestId('sample-menu'));
    // align="start" in RTL: the menu's right edge lines up with the trigger's right edge.
    expect(Math.abs(menu.x + menu.width - (trigger.x + trigger.width))).toBeLessThan(2);
    await snap(page, 'rtl-dropdown', false);
    await page.keyboard.press('Escape');

    await page.getByTestId('priority-select').click();
    const option = page.getByRole('option', { name: 'عاجل' });
    await expect(option).toBeVisible();
    await snap(page, 'rtl-select', false);
    await option.click();
    await expect(page.getByTestId('priority-select')).toContainText('عاجل');
  });

  test('form: Arabic validation messages, then success', async ({ page }) => {
    await page.goto('/dev/ui-gallery');
    const form = page.getByTestId('sample-form');
    await form.getByRole('button', { name: 'حفظ' }).click();
    await expect(form).toContainText('أدخل 3 أحرف على الأقل.');
    await expect(form).toContainText('يجب التأكيد قبل المتابعة.');
    await expect(form.getByLabel('العنوان')).toHaveAttribute('aria-invalid', 'true');
    await snap(page, 'rtl-form-errors', false);

    await form.getByLabel('العنوان').fill('أدوات مكتبية');
    await form.getByLabel('المبلغ (ر.س)').fill('1500.00');
    await form.getByRole('checkbox').click();
    await form.getByRole('button', { name: 'حفظ' }).click();
    await expect(page.getByTestId('form-success')).toBeVisible();
  });
});

test.describe('API client through the same-origin proxy', () => {
  test('state-changing request: cookie + CSRF token from /api/auth/me', async ({ page }) => {
    await page.goto('/dev/ui-gallery');
    await page.getByTestId('api-mutation').click();
    await expect(page.getByTestId('api-result')).toHaveText('نجح الطلب.');

    const log = await stubLog(page.request);
    const me = log.find((entry) => entry.path === '/api/auth/me');
    const mutation = log.find((entry) => entry.path === '/api/__e2e/mutation');
    expect(me).toBeDefined();
    expect(mutation).toMatchObject({ method: 'POST', csrf: 'e2e-csrf-token-0123456789' });
    expect(mutation?.cookie).toMatch(/naqsh_e2e_session=/);
  });

  test('REAUTH_REQUIRED opens the dialog, shows server field errors, then retries', async ({
    page,
  }) => {
    await page.goto('/dev/ui-gallery');
    await page.getByTestId('api-sensitive').click();
    const dialog = page.getByTestId('reauth-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('تأكيد الهوية');

    const code = dialog.getByLabel('رمز التحقق');
    await code.fill('12');
    await dialog.getByRole('button', { name: 'تأكيد' }).click();
    await expect(dialog).toContainText('أدخل رمزًا من 6 أرقام.');

    await code.fill('000000');
    await dialog.getByRole('button', { name: 'تأكيد' }).click();
    await expect(dialog).toContainText('الرمز غير صحيح.'); // server field issue (ErrorResponse.details)
    await expect(dialog).toContainText('تحقق من البيانات المدخلة.'); // generic form message
    await snap(page, 'rtl-reauth-dialog', false);

    await code.fill('123456');
    await dialog.getByRole('button', { name: 'تأكيد' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('api-result')).toHaveText('نجح الطلب.');

    const sensitive = (await stubLog(page.request)).filter(
      (entry) => entry.path === '/api/__e2e/sensitive',
    );
    expect(sensitive).toHaveLength(2); // the original call and exactly one retry
  });

  test('cancelling re-authentication fails the action with REAUTH_REQUIRED', async ({ page }) => {
    await page.goto('/dev/ui-gallery');
    await page.getByTestId('api-sensitive').click();
    await page.getByTestId('reauth-dialog').getByRole('button', { name: 'إلغاء' }).click();
    await expect(page.getByTestId('api-result')).toContainText('REAUTH_REQUIRED');
  });
});

test.describe('sign-in (F3)', () => {
  test('password, then authenticator code, then the home page', async ({ page }) => {
    await page.goto('/login?next=%2F');
    const card = page.getByTestId('login-password');
    await card.getByLabel('البريد الإلكتروني').fill('e2e.user@example.test');
    await card.getByLabel('كلمة المرور').fill('wrong-password-000');
    await card.getByRole('button', { name: 'متابعة' }).click();
    await expect(card).toContainText('البريد أو كلمة المرور غير صحيحة.');
    expect(page.url()).toContain('/login'); // no redirect loop on the sign-in page

    await card.getByLabel('كلمة المرور').fill('correct-password-123');
    await card.getByRole('button', { name: 'متابعة' }).click();
    const totp = page.getByTestId('login-totp');
    await expect(totp).toBeVisible();
    await snap(page, 'rtl-login-totp', false);

    await totp.getByLabel('رمز التحقق').fill('000000');
    await totp.getByRole('button', { name: 'تحقق' }).click();
    await expect(totp).toContainText('الرمز غير صحيح.');

    await totp.getByLabel('رمز التحقق').fill('123456');
    await totp.getByRole('button', { name: 'تحقق' }).click();
    await expect(page.getByTestId('welcome')).toContainText('مستخدم الاختبار');
    expect(new URL(page.url()).pathname).toBe('/');

    const log = await stubLog(page.request);
    const login = log.find((entry) => entry.path === '/api/auth/login');
    expect(login).toMatchObject({ method: 'POST', secretOk: true });
  });

  test('an invitation link without its token is refused on the page', async ({ page }) => {
    await page.goto('/invite');
    await expect(page.getByTestId('link-invalid')).toContainText('الرابط غير صالح');
  });
});

test.describe('purchase requests (B1)', () => {
  test('create a draft: server total shown, then the details page', async ({ page }) => {
    await page.goto('/requests/new');
    await expect(page.getByRole('heading', { name: 'طلب شراء جديد' })).toBeVisible();

    const pick = async (testId: string, option: string) => {
      await page.getByTestId(testId).click();
      await page.getByRole('option', { name: option }).click();
    };
    await pick('request-projectId', 'برج الرياض');
    await pick('request-departmentId', 'المشتريات');
    await pick('request-supplierId', 'مؤسسة البناء');
    await page.getByTestId('request-title').fill('توريد أسمنت');

    // Client validation in Arabic before anything is sent.
    await page.getByTestId('request-save').click();
    await expect(page.getByText('الوصف مطلوب.')).toBeVisible();

    const item = page.getByTestId('request-item').first();
    await item.getByTestId('item-description').fill('أسمنت بورتلاندي');
    await item.getByTestId('item-quantity').fill('2.5');
    await item.getByTestId('item-unit').fill('طن');
    await item.getByTestId('item-unitPrice').fill('10.10');
    await expect(page.getByText('الإجمالي التقديري')).toContainText('25.25');
    await snap(page, 'rtl-request-form', true);

    await page.getByTestId('request-save').click();
    await expect(page).toHaveURL(/\/requests\/PR-2026-00001$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('PR-2026-00001');
    await expect(page.getByText('مسودة').first()).toBeVisible();
    await expect(page.getByTestId('request-edit')).toBeVisible();

    const log = await stubLog(page.request);
    const create = log.find((entry) => entry.method === 'POST' && entry.path === '/api/requests');
    expect(create).toMatchObject({ secretOk: true });
    expect(create?.csrf).not.toBeNull();
  });
});
