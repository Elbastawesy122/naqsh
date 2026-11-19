// Four projects (a fourth project started this week). Neutral, clearly labelled test projects in a
// throwaway database: the real fourth project's details were not provided and are not invented.
// Checks lists, filters, request association, project-scoped authorization and report summaries.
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

let env: CoreTestEnv;
let app: Express;

const person = async (roles: Role[]) => {
  const user = await env.make.user({ roles });
  const session = await createTestSession(env.db, { userId: user.id, reauthAt: new Date() });
  return {
    id: user.id,
    headers: {
      Cookie: session.cookie,
      Origin: APP_ORIGIN,
      [ORIGIN_SECRET_HEADER]: ORIGIN_SECRET,
      'X-CSRF-Token': csrfTokenFor(env.config.AUTH_SECRET, session.sessionId),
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

it('lists, filters, associates and scopes four projects correctly', async () => {
  const admin = await person(['ADMIN']);
  const sm = await person(['SENIOR_MANAGEMENT']);
  const pms = await Promise.all([1, 2, 3, 4].map(() => person(['PROJECT_MANAGER'])));
  const requester = await person(['REQUESTER']);
  const adminUser = await env.make.user({ roles: ['ADMIN'] });
  const supplier = await env.make.supplier({ createdById: adminUser.id });
  const department = await env.make.department();

  const projects = [];
  for (const [i, pm] of pms.entries()) {
    projects.push(
      await env.make.project({
        primaryPmId: pm.id,
        // the requester works on projects 1 and 4 only
        memberIds: i === 0 || i === 3 ? [requester.id] : [],
      }),
    );
  }
  const fourth = projects[3];
  const first = projects[0];
  if (!fourth || !first) throw new Error('fixtures');

  // Lists: all four for Admin and Senior Management.
  for (const who of [admin, sm]) {
    const list = await request(app).get('/api/projects?pageSize=50').set(who.headers);
    expect(list.status).toBe(200);
    expect((list.body as { total: number }).total).toBe(4);
  }
  // A PM sees only their own project.
  const pm4List = await request(app)
    .get('/api/projects?pageSize=50')
    .set(pms[3]?.headers ?? {});
  expect((pm4List.body as { items: { id: string }[] }).items.map((p) => p.id)).toEqual([fourth.id]);

  // Request association: the requester creates one draft in project 1 and one in project 4.
  const create = (projectId: string, title: string) =>
    request(app)
      .post('/api/requests')
      .set(requester.headers)
      .send({
        projectId,
        departmentId: department.id,
        supplierId: supplier.id,
        title,
        items: [{ description: 'بند', quantity: '1', unit: 'قطعة', unitPrice: '100.00' }],
        requestedPriority: 'NORMAL',
        budgetExceeded: false,
      });
  const r1 = await create(first.id, 'طلب المشروع الأول');
  const r4 = await create(fourth.id, 'طلب المشروع الرابع');
  expect([r1.status, r4.status]).toEqual([201, 201]);
  expect((r4.body as { projectId: string }).projectId).toBe(fourth.id);
  // Not a member of project 2: refused.
  const r2 = await create(projects[1]?.id ?? '', 'غير مسموح');
  expect([403, 404, 422]).toContain(r2.status);

  // Filter: project 4 only.
  const filtered = await request(app)
    .get(`/api/requests?projectId=${fourth.id}`)
    .set(requester.headers);
  expect(
    (filtered.body as { items: { requestNo: string }[] }).items.map((i) => i.requestNo),
  ).toEqual([(r4.body as { requestNo: string }).requestNo]);

  // Submitted requests are visible to their own project's PM only.
  await env.db.purchaseRequest.updateMany({
    where: { projectId: { in: [first.id, fourth.id] } },
    data: { status: 'PENDING_APPROVAL' },
  });
  const forPm4 = await request(app)
    .get('/api/requests')
    .set(pms[3]?.headers ?? {});
  const seen = (forPm4.body as { items: { projectId: string }[] }).items.map((i) => i.projectId);
  expect(seen).toEqual([fourth.id]);
  const pm1Reads4 = await request(app)
    .get(`/api/requests/${(r4.body as { requestNo: string }).requestNo}`)
    .set(pms[0]?.headers ?? {});
  expect(pm1Reads4.status).toBe(404);

  // Report summary: by project, the fourth project counted on its own.
  const summary = await request(app).get('/api/reports/summary').set(sm.headers);
  expect(summary.status).toBe(200);
  const byProject = (summary.body as { byProject: { projectId: string; count: number }[] })
    .byProject;
  expect(byProject.find((p) => p.projectId === fourth.id)?.count).toBe(1);
  expect(byProject.find((p) => p.projectId === first.id)?.count).toBe(1);
});
