// D2 integration tests on a synthetic workbook (the real EX-10 file never enters the repository).
// Acceptance (§23.6 D2): counts and totals reconcile with a difference list; no record is editable;
// flags on the known cases; no duplicates on rerun; access restricted.
import type { Role } from '@naqsh/contracts';
import type { Express } from 'express';
import request from 'supertest';

import { createApp } from '../../../app.js';
import {
  APP_ORIGIN,
  type CoreTestEnv,
  ORIGIN_SECRET,
  setupCoreDatabase,
} from '../../../core/__tests__/support/core-db.js';
import { csrfTokenFor } from '../../../core/http/csrf.js';
import { ORIGIN_SECRET_HEADER } from '../../../core/http/security.js';
import { createTestSession } from '../../../core/testing/test-sessions.js';
import { createAuthModule, createMemoryMailer } from '../../auth/index.js';
import { buildModuleRoutes } from '../../index.js';
import { applyImport, EX10, type ImportSpec, planFromWorkbook, type Workbook } from '../index.js';

let env: CoreTestEnv;
let app: Express;

const H = EX10.headers;
const cols = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'] as const;
const row = (rowNo: number, values: string[], types: Partial<Record<string, string>> = {}) => ({
  rowNo,
  cells: Object.fromEntries(
    cols.map((c, i) => [
      c,
      { col: c, text: values[i] ?? '', type: types[c] ?? (c === 'B' || c === 'F' ? 'n' : 's') },
    ]),
  ),
});
// Seven rows: a duplicate pair (supplier spelled with/without hamza, amount in two forms), a k
// shorthand, an alias approver, the undocumented delegate in the October window, an evidence gap.
const book: Workbook = {
  sheetName: 'الطلبات',
  rows: [
    row(
      1,
      cols.map((c) => H[c]),
    ),
    row(
      2,
      [
        'PR-2026-0018',
        '46239',
        'طلال',
        'الواحة',
        'واجهات زجاجية',
        '30',
        '29130',
        'مؤسسة إم 85 للألمنيوم',
        'خالد / فهد',
        'معتمد',
        '',
      ],
      { G: 'n' },
    ),
    row(3, [
      'PR-2026-0019',
      '46239',
      'طلال',
      'الواحة',
      'واجهات زجاج',
      '30',
      '٢٩١٣٠',
      'مؤسسة إم 85 للالمنيوم',
      'خالد / فهد',
      'معتمد',
      '',
    ]),
    row(
      4,
      [
        'PR-2026-0044',
        '46246',
        'منصور',
        'الواحة',
        'مكيف',
        '21',
        '340500',
        'مورد ج',
        'خالد',
        'معتمد',
        '',
      ],
      { G: 'n' },
    ),
    row(5, [
      'PR-2026-0050',
      '46250',
      'وائل',
      'النخيل',
      'دهان',
      '10',
      '8.5k',
      'مورد د',
      'أبو فيصل / فهد',
      'معتمد',
      '',
    ]),
    row(6, [
      'PR-2026-0278',
      '46316',
      'هشام',
      'النخيل',
      'خزان',
      '50',
      '161,500.00 ر.س',
      'مورد هـ',
      'رامي / سعد / الرئيس التنفيذي',
      'معتمد',
      '',
    ]),
    row(
      7,
      [
        'PR-2026-0136',
        '46280',
        'سلمان',
        'برج الياسمين',
        'كابلات',
        '5',
        '99966.89999999999',
        'مورد و',
        'هاني',
        'مرفوض',
        'ملاحظة',
      ],
      { G: 'n' },
    ),
  ],
};
// 29130 + 29130 + 340500 + 8500 + 161500 + 99966.90
const spec: ImportSpec = { ...EX10, expectedRows: 6, expectedTotal: '668726.90', sha256: null };

const sessionFor = async (roles: Role[]) => {
  const user = await env.make.user({ roles });
  const session = await createTestSession(env.db, { userId: user.id });
  return {
    id: user.id,
    headers: {
      Cookie: session.cookie,
      'X-CSRF-Token': csrfTokenFor(env.config.AUTH_SECRET, session.sessionId),
      Origin: APP_ORIGIN,
      [ORIGIN_SECRET_HEADER]: ORIGIN_SECRET,
    },
  };
};

beforeAll(async () => {
  env = await setupCoreDatabase();
  const core = env.deps();
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, { routes: buildModuleRoutes(core, auth.routes) });
});

afterAll(async () => {
  await env.teardown();
});

describe('planning and reconciliation', () => {
  const plan = planFromWorkbook(book, 'a'.repeat(64), 'synthetic.xlsx', spec);

  it('reconciles counts and totals, and lists every normalization as a difference', () => {
    expect(plan.report).toMatchObject({
      rowCount: 6,
      totalAmount: '668726.90',
      reconciled: true,
      problems: [],
    });
    expect(plan.report.approximateAmounts).toEqual([
      { requestNo: 'PR-2026-0050', original: '8.5k', normalized: '8500.00' },
    ]);
    expect(plan.report.roundedAmounts).toEqual([
      { requestNo: 'PR-2026-0136', original: '99966.89999999999', normalized: '99966.90' },
    ]);
  });

  it('flags only the known cases, neutrally', () => {
    const flags: Record<string, string[]> = Object.fromEntries(
      plan.rows.map((r) => [r.legacyRequestNo ?? '', r.flags as string[]]),
    );
    expect(plan.report.duplicatePairs).toEqual([['PR-2026-0018', 'PR-2026-0019']]);
    expect(flags['PR-2026-0018']).toContain('DUPLICATE_CANDIDATE');
    expect(flags['PR-2026-0044']).toEqual(['APPROVAL_EVIDENCE_INCOMPLETE']);
    expect(flags['PR-2026-0050']).toEqual(['IDENTITY_UNVERIFIED']);
    expect(flags['PR-2026-0278']).toEqual(['IDENTITY_UNVERIFIED', 'DELEGATION_DOC_NEEDED']);
    expect(flags['PR-2026-0136']).toEqual([]);
  });

  it("refuses to reconcile a file that doesn't match the expected figures", () => {
    const wrong = planFromWorkbook(book, 'b'.repeat(64), 'synthetic.xlsx', {
      ...spec,
      expectedTotal: '1.00',
    });
    expect(wrong.report.reconciled).toBe(false);
    const withSha = planFromWorkbook(book, 'c'.repeat(64), 'synthetic.xlsx', {
      ...spec,
      sha256: 'd'.repeat(64),
    });
    expect(withSha.report.problems.join(' ')).toContain('SHA-256');
  });
});

describe('import', () => {
  it('writes nothing when the plan does not reconcile', async () => {
    const wrong = planFromWorkbook(book, 'e'.repeat(64), 'bad.xlsx', { ...spec, expectedRows: 7 });
    const result = await applyImport(env.db, wrong, { correlationId: 'cor_t', now: new Date() });
    expect(result.status).toBe('refused');
    expect(await env.db.importBatch.count()).toBe(0);
  });

  it('imports once, keeps the raw row, audits it, and a rerun never duplicates', async () => {
    const plan = planFromWorkbook(book, 'f'.repeat(64), 'synthetic.xlsx', spec);
    const first = await applyImport(env.db, plan, { correlationId: 'cor_t', now: new Date() });
    expect(first).toMatchObject({ status: 'imported', inserted: 6, skippedExisting: 0 });
    const again = await applyImport(env.db, plan, { correlationId: 'cor_t', now: new Date() });
    expect(again.status).toBe('already_imported');
    // Same rows in a different file (new SHA-256): the batch is recorded, no row is duplicated.
    const renamed = planFromWorkbook(book, '1'.repeat(64), 'copy.xlsx', spec);
    expect(
      await applyImport(env.db, renamed, { correlationId: 'cor_t', now: new Date() }),
    ).toMatchObject({
      status: 'imported',
      inserted: 0,
      skippedExisting: 6,
    });
    expect(await env.db.legacyPurchaseRequest.count()).toBe(6);
    const stored = await env.db.legacyPurchaseRequest.findFirstOrThrow({
      where: { legacyRequestNo: 'PR-2026-0019' },
    });
    expect(stored.raw).toMatchObject({ [H.G]: '٢٩١٣٠', [H.H]: 'مؤسسة إم 85 للالمنيوم' });
    expect(stored.originalAmountText).toBe('٢٩١٣٠');
    expect(stored.normalizedAmount?.toFixed(2)).toBe('29130.00');
    expect(stored.verificationStatus).toBe('NEEDS_REVIEW');
    expect(await env.db.auditLog.count({ where: { action: 'legacy.imported' } })).toBe(2);
  });

  it('gives the application role no way to edit or delete historical rows', async () => {
    await expect(
      env.db.$executeRaw`UPDATE legacy_purchase_requests SET normalized_amount = 1`,
    ).rejects.toThrow(/permission denied/);
    await expect(env.db.$executeRaw`DELETE FROM legacy_purchase_requests`).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe('read-only screens', () => {
  it('lets Finance read, refuses a requester, and filters by flag', async () => {
    const finance = await sessionFor(['FINANCE_MANAGER']);
    const list = await request(app)
      .get('/api/legacy/requests?flag=DELEGATION_DOC_NEEDED')
      .set(finance.headers);
    expect(list.status).toBe(200);
    const body = list.body as {
      items: { legacyRequestNo: string }[];
      total: number;
      batch: unknown;
    };
    expect(body.items.map((i) => i.legacyRequestNo)).toEqual(['PR-2026-0278']);
    expect(body.batch).not.toBeNull();
    const requester = await sessionFor(['REQUESTER']);
    expect((await request(app).get('/api/legacy/requests').set(requester.headers)).status).toBe(
      403,
    );
  });

  it('lets only the Auditor add a note, audits it, and keeps WhatsApp evidence off until EX-12', async () => {
    const id = (
      await env.db.legacyPurchaseRequest.findFirstOrThrow({
        where: { legacyRequestNo: 'PR-2026-0044' },
      })
    ).id;
    const auditor = await sessionFor(['AUDITOR']);
    const finance = await sessionFor(['FINANCE_MANAGER']);
    const path = `/api/legacy/requests/${id}/notes`;
    expect((await request(app).post(path).set(finance.headers).send({ note: 'x' })).status).toBe(
      403,
    );
    const ok = await request(app)
      .post(path)
      .set(auditor.headers)
      .send({ note: 'تمت المطابقة مع الفاتورة', verificationStatus: 'REVIEWED' });
    expect(ok.status).toBe(201);
    const evidence = await request(app)
      .post(path)
      .set(auditor.headers)
      .send({
        note: 'دليل',
        excerpt: 'تمام اعتمد',
        evidenceRef: { messageAt: '2026-08-12T09:00:00.000Z', senderAsShown: 'فهد' },
      });
    expect(evidence.status).toBe(422);
    const detail = await request(app).get(`/api/legacy/requests/${id}`).set(finance.headers);
    expect((detail.body as { notes: { note: string }[] }).notes.map((n) => n.note)).toEqual([
      'تمت المطابقة مع الفاتورة',
    ]);
    expect(
      await env.db.auditLog.count({ where: { action: 'legacy.review_note_added', entityId: id } }),
    ).toBe(1);
  });
});
