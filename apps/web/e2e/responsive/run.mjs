// Responsive check (CI, .github/workflows/responsive.yml). Seeds a throwaway database through the
// real demo signup and API, then renders every implemented page at each viewport with the role that
// may open it. For each page × viewport it records:
//   - page-level horizontal overflow, with the elements that cause it (scrollable containers such
//     as tables are allowed to scroll inside themselves);
//   - console errors, uncaught page errors and failed requests;
//   - a full-page screenshot.
// Behavioural checks on a short phone screen (375×600): the mobile menu scrolls to its last item,
// the user menu stays on screen, and dialogs keep their actions reachable.
//
//   node apps/web/e2e/responsive/run.mjs <outDir>      (RESPONSIVE_STRICT=1 → exit 1 on any issue)
/* global document, getComputedStyle -- the measure() body runs in the page (page.evaluate). */
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { chromium } from '@playwright/test';

import { ORIGIN, Session } from './client.mjs';

const outDir = resolve(process.argv[2] ?? 'responsive-report');
const shots = join(outDir, 'screenshots');
mkdirSync(shots, { recursive: true });
const VIEWPORTS = (process.env['RESPONSIVE_VIEWPORTS'] ?? '320,375,430,768,1024,1366')
  .split(',')
  .map(Number);
const STRICT = process.env['RESPONSIVE_STRICT'] === '1';
const log = (...a) => {
  console.log(...a);
};

// ---------------------------------------------------------------------------------------------
// 1. Seed (safe demo fixtures). Long Arabic names and mixed Arabic/English text on purpose.
const users = {
  admin: ['ADMIN', 'ui-admin@example.test', 'مسؤول النظام التجريبي للاختبار'],
  sm: ['SENIOR_MANAGEMENT', 'ui-sm@example.test', 'الإدارة العليا التجريبية'],
  fm: ['FINANCE_MANAGER', 'ui-fm@example.test', 'المدير المالي التجريبي'],
  pm1: ['PROJECT_MANAGER', 'ui-pm1@example.test', 'مدير المشروع الأول'],
  pm2: ['PROJECT_MANAGER', 'ui-pm2@example.test', 'مدير المشروع البديل'],
  req: ['REQUESTER', 'ui-requester@example.test', 'عبدالرحمن بن محمد بن عبدالله الأحمدي'],
  aud: ['AUDITOR', 'ui-auditor@example.test', 'المدقق التجريبي'],
};
const s = {};
for (const [key, [role, email, name]] of Object.entries(users)) {
  s[key] = new Session(email);
  await s[key].signUp(role, name);
}
log('seed: accounts', Object.keys(s).length);

const dep = await s.admin.call('POST', '/api/departments', { name: 'إدارة المشتريات والعقود' });
await s.admin.call('POST', '/api/departments', { name: 'الإدارة الهندسية' });
const projects = [];
for (const [code, name] of [
  ['RIYADH-TOWER-01', 'مشروع برج الرياض التجاري — المرحلة الأولى'],
  ['JED-PORT-22', 'توسعة ميناء جدة الإسلامي (Jeddah Port Expansion)'],
  ['NEOM-LINE-7', 'البنية التحتية لخط نيوم'],
]) {
  projects.push(await s.admin.call('POST', '/api/projects', { code, name }));
}
const suppliers = [];
for (const body of [
  {
    name: 'شركة الإنشاءات الحديثة المحدودة للمقاولات العامة',
    crNumber: '1010123456',
    vatNumber: '300123456700003',
  },
  { name: 'Al-Faisal Trading Est. مؤسسة الفيصل التجارية', crNumber: '4030987654' },
  { name: 'مصنع الخليج للحديد', crNumber: '2050112233' },
  { name: 'مورد قيد الاعتماد' },
]) {
  suppliers.push(await s.admin.call('POST', '/api/suppliers', body));
}
for (const supplier of suppliers.slice(0, 3)) {
  await s.fm.call('POST', `/api/suppliers/${supplier.id}/approve`);
}
for (const project of projects) {
  await s.sm.call('PUT', `/api/projects/${project.id}/managers`, {
    primaryPmId: s.pm1.userId,
    backupPmId: s.pm2.userId,
  });
  await s.admin.call('POST', `/api/projects/${project.id}/members`, { userId: s.req.userId });
}
const titles = [
  'توريد مواد خرسانية للمرحلة الأولى من مشروع البرج التجاري',
  'شراء معدات سلامة وأدوات حماية شخصية للعاملين في الموقع',
  'Emergency generator rental — استئجار مولد كهربائي طارئ',
  'توريد حديد تسليح',
  'عقد صيانة دورية للرافعات البرجية لمدة اثني عشر شهرًا مع قطع الغيار',
  'أدوات مكتبية',
];
const requests = [];
for (const [i, title] of titles.entries()) {
  requests.push(
    await s.req.call('POST', '/api/requests', {
      projectId: projects[i % projects.length].id,
      departmentId: dep.id,
      supplierId: suppliers[i % 3].id,
      title,
      purpose: 'تغطية احتياجات الموقع خلال الربع القادم وفق الجدول الزمني المعتمد.',
      items: Array.from({ length: 1 + (i % 4) }, (_, n) => ({
        description:
          n % 2
            ? 'Steel rebar 16mm — حديد تسليح مقاس ١٦ مم'
            : 'خرسانة جاهزة مقاومة للأملاح، توريد وتركيب حسب المواصفات المعتمدة',
        quantity: String(10 * (n + 1)),
        unit: n % 2 ? 'طن' : 'متر مكعب',
        unitPrice: (123456.75 * (n + 1)).toFixed(2),
      })),
      requestedPriority: i === 2 ? 'URGENT' : 'NORMAL',
      ...(i === 2 ? { urgencyReason: 'انقطاع التيار في الموقع' } : {}),
      budgetExceeded: false,
    }),
  );
}
// D2 historical data (synthetic rows from legacy-fixture.sql, applied by the workflow). Checks the
// read-only API behind the screens end to end through the web proxy: access, the duplicate filter,
// an Auditor review note, the EX-12 evidence gate, and that other roles cannot add notes.
const expectStatus = (label, r, status) => {
  if (r.status !== status) {
    throw new Error(`${label}: expected HTTP ${String(status)}, got ${String(r.status)}`);
  }
};
const legacyAll = await s.aud.call('GET', '/api/legacy/requests');
if (legacyAll.total !== 4 || legacyAll.batch?.rowCount !== 4) {
  throw new Error(`legacy fixture missing: total ${String(legacyAll.total)}`);
}
const dupes = await s.fm.call('GET', '/api/legacy/requests?flag=DUPLICATE_CANDIDATE');
if (dupes.items.length !== 2) throw new Error('legacy duplicate filter: expected the pair');
const legacyId = dupes.items[0].id;
expectStatus('legacy read by requester', await s.req.request('GET', '/api/legacy/requests'), 403);
expectStatus(
  'legacy note by finance manager',
  await s.fm.request('POST', `/api/legacy/requests/${legacyId}/notes`, { note: 'x' }),
  403,
);
expectStatus(
  'legacy evidence before EX-12',
  await s.aud.request('POST', `/api/legacy/requests/${legacyId}/notes`, {
    note: 'مع مقتطف',
    excerpt: 'نص',
  }),
  422,
);
await s.aud.call('POST', `/api/legacy/requests/${legacyId}/notes`, {
  note: 'مطابقة مع السطر المقابل: نفس المورد بكتابة مختلفة ونفس المبلغ. يُرجّح أنه تكرار.',
  verificationStatus: 'REVIEWED',
});
const legacyDetail = await s.sm.call('GET', `/api/legacy/requests/${legacyId}`);
if (legacyDetail.notes.length !== 1 || legacyDetail.evidenceEnabled !== false) {
  throw new Error('legacy detail: expected one note and evidence disabled');
}
log('seed: legacy checks passed');

log('seed: data ready', {
  projects: projects.length,
  suppliers: suppliers.length,
  requests: requests.length,
});

// ---------------------------------------------------------------------------------------------
// 2. Pages (every implemented route; the role that may open it).
const requestNo = requests[0].requestNo;
const PAGES = [
  ['login', '/login', null],
  ['signup', '/signup', null],
  ['forgot-password', '/forgot-password', null],
  ['reset-password', '/reset-password', null],
  ['invite', '/invite', null],
  ['dashboard-admin', '/', 'admin'],
  ['dashboard-requester', '/', 'req'],
  ['notifications', '/notifications', 'fm'],
  ['projects', '/projects', 'admin'],
  ['project-detail', `/projects/${projects[0].id}`, 'admin'],
  ['suppliers', '/suppliers', 'admin'],
  ['supplier-detail', `/suppliers/${suppliers[0].id}`, 'admin'],
  ['requests', '/requests', 'req'],
  ['request-new', '/requests/new', 'req'],
  ['request-detail', `/requests/${requestNo}`, 'req'],
  ['request-edit', `/requests/${requestNo}/edit`, 'req'],
  ['review-flags', '/review-flags', 'fm'],
  ['reports', '/reports', 'sm'],
  ['audit', '/audit', 'aud'],
  ['approvals', '/approvals', 'pm1'],
  ['delegations', '/delegations', 'fm'],
  ['retention', '/retention', 'aud'],
  ['legacy', '/legacy', 'aud'],
  ['legacy-detail', `/legacy/${legacyId}`, 'aud'],
  ['admin', '/admin', 'admin'],
  ['admin-users', '/admin/users', 'admin'],
  ['admin-departments', '/admin/departments', 'admin'],
  ['admin-settings', '/admin/settings', 'admin'],
  ['admin-integration', '/admin/integration', 'admin'],
  ['admin-ai', '/admin/ai', 'admin'],
  ['admin-requests', '/admin/requests', 'admin'],
];
// Requests a page may legitimately see fail (the session probe on public pages).
const EXPECTED_FAILURES = [/^401 \/api\/auth\/me$/, /^404 \/favicon\.ico$/];

const browser = await chromium.launch({ headless: true });
const newPage = async (who, viewport) => {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    isMobile: viewport.width < 600,
    hasTouch: viewport.width <= 1024,
    locale: 'ar-SA',
  });
  if (who) {
    await s[who].ensure();
    await context.addCookies(
      Object.entries(s[who].cookies).map(([name, value]) => ({ name, value, url: ORIGIN })),
    );
  }
  const page = await context.newPage();
  const errors = [];
  const failed = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 300));
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.status() >= 400 && !path.startsWith('/_next/'))
      failed.push(`${String(r.status())} ${path}`);
  });
  return { context, page, errors, failed };
};
const open = async (page, path) => {
  await page.goto(ORIGIN + path, { waitUntil: 'load', timeout: 90_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
};

const measure = () => {
  const W = document.documentElement.clientWidth;
  const culprits = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || getComputedStyle(el).position === 'fixed') continue;
    if (r.right <= W + 1 && r.left >= -1) continue;
    let p = el.parentElement;
    let contained = false;
    while (p && p !== document.body) {
      if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) {
        contained = true;
        break;
      }
      p = p.parentElement;
    }
    if (contained) continue;
    // Report the innermost offenders only (their ancestors overflow because of them).
    if ([...el.children].some((c) => c.getBoundingClientRect().right > W + 1)) continue;
    const slot = el.getAttribute('data-slot');
    culprits.push(
      `${el.tagName.toLowerCase()}${slot ? `[${slot}]` : ''} "${(el.textContent ?? '').trim().slice(0, 30)}" ${String(Math.round(r.left))}→${String(Math.round(r.right))}`,
    );
  }
  return {
    clientWidth: W,
    scrollWidth: document.documentElement.scrollWidth,
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    demoBanner: document.querySelector('[data-testid=demo-banner]') !== null,
    culprits: [...new Set(culprits)].slice(0, 6),
  };
};

const results = [];
const issues = [];
const height = (w) => (w < 600 ? 740 : w <= 1024 ? 1024 : 800);

for (const [name, path, who] of PAGES) {
  for (const width of VIEWPORTS) {
    const { context, page, errors, failed } = await newPage(who, { width, height: height(width) });
    const row = { page: name, path, role: who ? users[who][0] : 'public', width };
    try {
      await open(page, path);
      Object.assign(row, await page.evaluate(measure));
      row.finalPath = new URL(page.url()).pathname;
      row.screenshot = `screenshots/${name}-${String(width)}.png`;
      await page.screenshot({ path: join(outDir, row.screenshot), fullPage: true });
    } catch (error) {
      row.error = String(error).slice(0, 300);
    }
    row.consoleErrors = [...new Set(errors)];
    row.failedRequests = [...new Set(failed)].filter(
      (f) => !EXPECTED_FAILURES.some((re) => re.test(f)),
    );
    await context.close();

    const problems = [];
    if (row.error) problems.push(`load error: ${row.error}`);
    if (row.scrollWidth > row.clientWidth) {
      problems.push(
        `horizontal overflow +${String(row.scrollWidth - row.clientWidth)}px: ${row.culprits.join('; ')}`,
      );
    }
    if (row.finalPath && row.finalPath !== path.split('?')[0])
      problems.push(`redirected to ${row.finalPath}`);
    if (row.dir !== undefined && row.dir !== 'rtl') problems.push(`dir=${String(row.dir)}`);
    if (row.demoBanner === false) problems.push('demo banner missing');
    for (const e of row.consoleErrors) problems.push(`console: ${e}`);
    for (const f of row.failedRequests) problems.push(`request failed: ${f}`);
    row.problems = problems;
    results.push(row);
    for (const p of problems) issues.push(`${name} @${String(width)}: ${p}`);
    log(
      `${name.padEnd(20)} ${String(width).padStart(4)}  ${problems.length ? `✖ ${problems[0].slice(0, 140)}` : '✔'}`,
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 3. Behavioural checks on a short phone screen.
const SHORT = { width: 375, height: 600 };
const interactions = [];
const check = async (label, who, path, fn) => {
  const { context, page, errors } = await newPage(who, SHORT);
  let outcome;
  try {
    await open(page, path);
    outcome = await fn(page);
    await page.screenshot({ path: join(shots, `interaction-${label}.png`) });
  } catch (error) {
    outcome = { ok: false, detail: String(error).slice(0, 300) };
  }
  if (errors.length)
    outcome = { ok: false, detail: `${outcome.detail ?? ''} console: ${errors[0]}` };
  await context.close();
  interactions.push({
    check: label,
    ...outcome,
    screenshot: `screenshots/interaction-${label}.png`,
  });
  if (!outcome.ok) issues.push(`interaction ${label}: ${outcome.detail}`);
  log(`interaction ${label.padEnd(28)} ${outcome.ok ? '✔' : `✖ ${outcome.detail}`}`);
};
const inViewport = (box, vp) =>
  box !== null &&
  box.y >= -1 &&
  box.y + box.height <= vp.height + 1 &&
  box.x >= -1 &&
  box.x + box.width <= vp.width + 1;

await check('mobile-menu-admin', 'admin', '/', async (page) => {
  await page.getByRole('button', { name: 'فتح القائمة' }).click();
  const nav = page.getByTestId('mobile-nav');
  await nav.waitFor();
  const items = nav.locator('li');
  const last = items.last();
  await last.scrollIntoViewIfNeeded();
  const box = await last.boundingBox();
  return {
    ok: inViewport(box, SHORT),
    detail: `${String(await items.count())} items; last item box ${JSON.stringify(box)}`,
  };
});
await check('user-menu-long-name', 'req', '/', async (page) => {
  await page.getByTestId('user-menu-trigger').click();
  const menu = page.getByTestId('user-menu');
  await menu.waitFor();
  const box = await menu.boundingBox();
  return { ok: inViewport(box, SHORT), detail: `menu box ${JSON.stringify(box)}` };
});
for (const [label, who, path, button] of [
  ['dialog-invite-user', 'admin', '/admin/users', /دعوة/],
  ['dialog-new-project', 'admin', '/projects', /مشروع جديد/],
  ['dialog-new-supplier', 'admin', '/suppliers', /إدخال مورد|مورد جديد/],
  ['dialog-audit-export', 'aud', '/audit', /تصدير/],
]) {
  await check(label, who, path, async (page) => {
    await page.getByRole('button', { name: button }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const actions = dialog.locator('[data-slot=dialog-footer] button, button[type=submit]');
    const lastAction = actions.last();
    await lastAction.scrollIntoViewIfNeeded();
    const box = await lastAction.boundingBox();
    const frame = await dialog.boundingBox();
    const ok = inViewport(box, SHORT) && frame !== null && frame.y >= -1;
    return { ok, detail: `dialog ${JSON.stringify(frame)}; last action ${JSON.stringify(box)}` };
  });
}
// The attachments panel on request details (B2): a real upload through the browser, the web proxy
// and the API into job-local storage, then the new row is listed.
await check('attachment-upload', 'req', `/requests/${requestNo}`, async (page) => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  await page
    .getByTestId('attachment-input')
    .setInputFiles({ name: 'عرض-سعر-تجريبي.png', mimeType: 'image/png', buffer: png });
  const row = page.getByTestId('attachment-row').first();
  await row.waitFor({ timeout: 30_000 });
  const failed = await page.getByTestId('attachment-error').count();
  return {
    ok: failed === 0,
    detail: `rows ${String(await page.getByTestId('attachment-row').count())}`,
  };
});
await browser.close();

// ---------------------------------------------------------------------------------------------
// 4. Reports.
writeFileSync(
  join(outDir, 'report.json'),
  JSON.stringify({ origin: ORIGIN, viewports: VIEWPORTS, results, interactions, issues }, null, 1),
);
const pages = [...new Set(results.map((r) => r.page))];
const lines = [
  '# Responsive check',
  '',
  `Viewports: ${VIEWPORTS.join(', ')} px · pages: ${String(pages.length)} · issues: ${String(issues.length)}`,
  '',
  `| Page | Role | ${VIEWPORTS.map((v) => `${String(v)}`).join(' | ')} |`,
  `| --- | --- | ${VIEWPORTS.map(() => '---').join(' | ')} |`,
  ...pages.map((p) => {
    const rows = results.filter((r) => r.page === p);
    return `| ${p} | ${rows[0].role} | ${VIEWPORTS.map((v) => {
      const r = rows.find((x) => x.width === v);
      return !r ? '–' : r.problems.length ? `✖ ${String(r.problems.length)}` : '✔';
    }).join(' | ')} |`;
  }),
  '',
  '| Interaction (375×600) | Result |',
  '| --- | --- |',
  ...interactions.map(
    (i) => `| ${i.check} | ${i.ok ? '✔' : `✖ ${String(i.detail).replaceAll('|', '/')}`} |`,
  ),
  '',
  issues.length ? '## Issues' : '## No issues',
  ...issues.map((i) => `- ${i.replaceAll('\n', ' ')}`),
  '',
];
writeFileSync(join(outDir, 'report.md'), lines.join('\n'));
if (process.env['GITHUB_STEP_SUMMARY'])
  appendFileSync(process.env['GITHUB_STEP_SUMMARY'], lines.join('\n'));
log(`\n${String(issues.length)} issue(s). Report: ${join(outDir, 'report.md')}`);
if (STRICT && issues.length) process.exit(1);
