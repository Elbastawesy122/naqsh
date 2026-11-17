// E2 integration tests on a fixed data set whose figures are computed by hand below.
// Acceptance: the numbers match; the dashboard has no personal data; the scope is respected.
//
// Fixed set (amounts SAR):
//   P1  R1 APPROVED  1000.00  budget exceeded; cycle 10 h; PM and Finance steps both by A (D-21)
//   P1  R2 PENDING   2000.00  sole-source exception; PM step pending for 30 days (overdue)
//   P2  R3 CANCELLED  500.00
//   P1  R4 DRAFT     9999.00  never counted (drafts are private)
// Expected (all projects): APPROVED 1/1000.00, PENDING_APPROVAL 1/2000.00, CANCELLED 1/500.00;
// average approval 10 h; 1 overdue step; 1 budget overrun; 1 quote exception; 1 multi-step.
import {
  ApproverPerformanceResponse,
  ErrorResponse,
  ReportSummaryResponse,
  type Role,
} from '@naqsh/contracts';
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

let env: CoreTestEnv;
let app: Express;
let p1: string;
let p2: string;
let approverA: string;
let pmHeaders: Record<string, string>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const headersFor = async (userId: string) => {
  const session = await createTestSession(env.db, { userId });
  return {
    Cookie: session.cookie,
    'X-CSRF-Token': csrfTokenFor(env.config.AUTH_SECRET, session.sessionId),
    Origin: APP_ORIGIN,
    [ORIGIN_SECRET_HEADER]: ORIGIN_SECRET,
  };
};
const as = async (roles: Role[]) => headersFor((await env.make.user({ roles })).id);
const get = (headers: Record<string, string>, path: string) => request(app).get(path).set(headers);

beforeAll(async () => {
  env = await setupCoreDatabase();
  const core = env.deps();
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, { routes: buildModuleRoutes(core, auth.routes) });

  const admin = await env.make.user({ roles: ['ADMIN'] });
  const pm = await env.make.user({ roles: ['PROJECT_MANAGER'] });
  const a = await env.make.user({ roles: ['PROJECT_MANAGER', 'FINANCE_MANAGER'] });
  approverA = a.id;
  pmHeaders = await headersFor(pm.id);
  const requester = await env.make.user();
  const project1 = await env.make.project({ primaryPmId: pm.id, memberIds: [requester.id] });
  const project2 = await env.make.project();
  p1 = project1.id;
  p2 = project2.id;
  const department = await env.make.department();
  const supplier = await env.make.supplier({ createdById: admin.id });
  const make = (
    projectId: string,
    status: 'APPROVED' | 'PENDING_APPROVAL' | 'CANCELLED' | 'DRAFT',
    unitPrice: string,
  ) =>
    env.make.purchaseRequest({
      requesterId: requester.id,
      projectId,
      departmentId: department.id,
      supplierId: supplier.id,
      status,
      items: [{ quantity: '1', unitPrice }],
    });

  const now = Date.now();
  // R1: approved in 10 hours, both steps by the same person A.
  const r1 = await make(p1, 'APPROVED', '1000.00');
  await env.db.purchaseRequest.update({
    where: { id: r1.id },
    data: { budgetExceeded: true, budgetReason: 'تجاوز بسبب ارتفاع الأسعار' },
  });
  const c1 = await env.make.approvalCycle({ requestId: r1.id, chain: ['PM', 'FINANCE'] });
  const started = new Date(now - 5 * DAY);
  for (const step of c1.steps) {
    await env.db.approvalStep.update({
      where: { id: step.id },
      data: {
        status: 'APPROVED',
        decision: 'APPROVED',
        decidedById: a.id,
        assignedAt: new Date(started.getTime() + (step.stepOrder - 1) * 4 * HOUR),
        decidedAt: new Date(started.getTime() + step.stepOrder * 4 * HOUR),
      },
    });
  }
  await env.db.approvalCycle.update({
    where: { id: c1.id },
    data: {
      status: 'APPROVED',
      startedAt: started,
      closedAt: new Date(started.getTime() + 10 * HOUR),
    },
  });

  // R2: pending at the PM for 30 days (overdue past CFG-04's 2 business days), sole source.
  const r2 = await make(p1, 'PENDING_APPROVAL', '2000.00');
  await env.db.purchaseRequest.update({
    where: { id: r2.id },
    data: { quoteException: 'SOLE_SOURCE', quoteExceptionReason: 'وكيل حصري' },
  });
  const c2 = await env.make.approvalCycle({ requestId: r2.id, chain: ['PM'] });
  await env.db.approvalStep.update({
    where: { id: c2.steps[0]?.id ?? '' },
    data: { assignedAt: new Date(now - 30 * DAY) },
  });

  const r3 = await make(p2, 'DRAFT', '500.00');
  await env.db.purchaseRequest.update({
    where: { id: r3.id },
    data: {
      status: 'CANCELLED',
      cancelReason: 'لم يعد مطلوبًا',
      cancelledById: requester.id,
      cancelledAt: new Date(),
    },
  });
  await make(p1, 'DRAFT', '9999.00');
});

afterAll(async () => {
  await env.teardown();
});

const summaryOf = (response: request.Response) => ReportSummaryResponse.parse(response.body);

describe('summary figures (fixed set)', () => {
  it('match the hand-computed values for an all-projects reader', async () => {
    const finance = await as(['FINANCE_MANAGER']);
    const s = summaryOf(await get(finance, '/api/reports/summary'));
    expect(s.byStatus).toEqual(
      expect.arrayContaining([
        { status: 'PENDING_APPROVAL', count: 1, totalAmount: '2000.00' },
        { status: 'APPROVED', count: 1, totalAmount: '1000.00' },
        { status: 'CANCELLED', count: 1, totalAmount: '500.00' },
      ]),
    );
    expect(s.byStatus).toHaveLength(3); // no DRAFT
    expect(s.byProject).toEqual(
      expect.arrayContaining([
        { projectId: p1, count: 2, totalAmount: '3000.00' },
        { projectId: p2, count: 1, totalAmount: '500.00' },
      ]),
    );
    expect(s).toMatchObject({
      averageApprovalHours: 10,
      overdueSteps: 1,
      budgetExceededCount: 1,
      quoteExceptionCount: 1,
      multiStepSamePersonCount: 1,
      amountsHidden: false,
    });
  });

  it('respects the scope: a PM sees its project only; Admin sees counts without amounts; requesters none', async () => {
    const pm = summaryOf(await get(pmHeaders, '/api/reports/summary'));
    expect(pm.byProject).toEqual([{ projectId: p1, count: 2, totalAmount: '3000.00' }]);
    expect(pm.byStatus.reduce((n, r) => n + r.count, 0)).toBe(2);

    const admin = summaryOf(await get(await as(['ADMIN']), '/api/reports/summary'));
    expect(admin.amountsHidden).toBe(true);
    expect(admin.byStatus.every((r) => r.totalAmount === '0.00')).toBe(true);
    expect(admin.byStatus.reduce((n, r) => n + r.count, 0)).toBe(3);

    const denied = await get(await as(['REQUESTER']), '/api/reports/summary');
    expect(denied.status).toBe(403);
    expect(ErrorResponse.parse(denied.body).error.code).toBe('FORBIDDEN');
  });

  it('filters by project and time window, and exports CSV for the same reader', async () => {
    const finance = await as(['FINANCE_MANAGER']);
    const p2Only = summaryOf(await get(finance, `/api/reports/summary?projectId=${p2}`));
    expect(p2Only.byStatus).toEqual([{ status: 'CANCELLED', count: 1, totalAmount: '500.00' }]);
    const future = summaryOf(
      await get(
        finance,
        `/api/reports/summary?from=${encodeURIComponent(new Date(Date.now() + DAY).toISOString())}`,
      ),
    );
    expect(future.byStatus).toEqual([]);

    const csv = await get(finance, '/api/reports/summary?format=csv');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('section,key,count,total_amount');
    expect(csv.text).toContain('status,APPROVED,1,1000.00');
  });
});

describe('approver performance and executive dashboard', () => {
  it('performance: Finance and Senior Management only, decisions per approver', async () => {
    const report = ApproverPerformanceResponse.parse(
      (await get(await as(['SENIOR_MANAGEMENT']), '/api/reports/approver-performance')).body,
    );
    expect(report.items).toEqual([
      expect.objectContaining({
        userId: approverA,
        decisions: 2,
        approvals: 2,
        rejections: 0,
        averageDecisionHours: 4,
      }),
    ]);
    expect((await get(pmHeaders, '/api/reports/approver-performance')).status).toBe(403);
    expect((await get(await as(['CEO']), '/api/reports/approver-performance')).status).toBe(403);
  });

  it('dashboard: all projects for executives, no personal data, no CSV', async () => {
    const ceo = await as(['CEO']);
    const response = await get(ceo, '/api/reports/executive-dashboard');
    const dashboard = summaryOf(response);
    expect(dashboard.byStatus.reduce((n, r) => n + r.count, 0)).toBe(3);
    expect(JSON.stringify(response.body)).not.toContain(approverA);
    expect(JSON.stringify(response.body)).not.toMatch(/@|fullName|email/);
    expect((await get(ceo, '/api/reports/executive-dashboard?format=csv')).status).toBe(400);
    expect((await get(pmHeaders, '/api/reports/executive-dashboard')).status).toBe(403);
  });
});
