// A2 integration tests (real PostgreSQL): projects (scope, archive guard, managers, members),
// departments, and the supplier lifecycle with its events.
// Acceptance: no deletion of a project or supplier; an unapproved or suspended supplier is not
// offered for selection; editing a supplier doesn't change snapshots; every operation is audited.
import { ErrorResponse, ProjectDto, type Role, SupplierDto } from '@naqsh/contracts';
import type { Express } from 'express';
import request from 'supertest';

import { createApp } from '../../../app.js';
import { verifyAuditChain } from '../../../core/audit/verify.js';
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

beforeAll(async () => {
  env = await setupCoreDatabase();
  const core = env.deps();
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, { routes: buildModuleRoutes(core, auth.routes) });
});

afterAll(async () => {
  await env.teardown();
});

interface Actor {
  id: string;
  headers: Record<string, string>;
}

const actor = async (roles: Role[], options: { reauth?: boolean } = {}): Promise<Actor> => {
  const user = await env.make.user({ roles });
  const session = await createTestSession(env.db, {
    userId: user.id,
    reauthAt: options.reauth ? new Date() : null,
  });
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

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (who: Actor, method: Method, path: string, body?: object) => {
  const req = request(app)[method](path).set(who.headers);
  return body === undefined ? req : req.send(body);
};
const expectError = (response: request.Response, status: number, code: string) => {
  expect(response.status).toBe(status);
  expect(ErrorResponse.parse(response.body).error.code).toBe(code);
};
const auditActions = async (entityId: string) =>
  (await env.db.auditLog.findMany({ where: { entityId }, orderBy: { seq: 'asc' } })).map(
    (a) => a.action,
  );
/** Loose view of a JSON body for assertions (lists, ids, flags). */
interface Loose {
  items: { id: string }[];
  total: number;
  id: string;
  isActive: boolean;
}
const body = (response: request.Response): Loose => response.body as Loose;

describe('projects (§9.2)', () => {
  it('Admin creates, renames and archives; duplicates refused; no delete endpoint exists', async () => {
    const admin = await actor(['ADMIN']);
    const created = await call(admin, 'post', '/api/projects', {
      code: 'PRJ-A2-01',
      name: 'برج الرياض',
    });
    expect(created.status).toBe(201);
    const project = ProjectDto.parse(created.body);
    expectError(
      await call(admin, 'post', '/api/projects', { code: 'PRJ-A2-01', name: 'x' }),
      409,
      'STATE_CONFLICT',
    );
    expect(
      (await call(admin, 'patch', `/api/projects/${project.id}`, { name: 'برج الرياض 2' })).status,
    ).toBe(200);
    expect((await call(admin, 'delete', `/api/projects/${project.id}`)).status).toBe(404);

    const archived = await call(admin, 'post', `/api/projects/${project.id}/archive`);
    expect(ProjectDto.parse(archived.body).status).toBe('ARCHIVED');
    expectError(
      await call(admin, 'post', `/api/projects/${project.id}/archive`),
      409,
      'STATE_CONFLICT',
    );
    expect(await auditActions(project.id)).toEqual([
      'project.created',
      'project.renamed',
      'project.archived',
    ]);
    // Requesters can't manage projects.
    const requester = await actor(['REQUESTER']);
    expectError(
      await call(requester, 'post', '/api/projects', { code: 'PRJ-X1', name: 'x' }),
      403,
      'FORBIDDEN',
    );
  });

  it('refuses to archive a project with requests waiting for approval', async () => {
    const admin = await actor(['ADMIN']);
    const project = await env.make.project();
    const department = await env.make.department();
    const supplier = await env.make.supplier({ createdById: admin.id });
    const requester = await env.make.user();
    await env.make.purchaseRequest({
      requesterId: requester.id,
      projectId: project.id,
      departmentId: department.id,
      supplierId: supplier.id,
      status: 'PENDING_APPROVAL',
    });
    expectError(
      await call(admin, 'post', `/api/projects/${project.id}/archive`),
      422,
      'RULE_VIOLATION',
    );
  });

  it('only Senior Management assigns PMs, with step-up, to active PM role holders', async () => {
    const admin = await actor(['ADMIN'], { reauth: true });
    const sm = await actor(['SENIOR_MANAGEMENT'], { reauth: true });
    const smStale = await actor(['SENIOR_MANAGEMENT']);
    const project = await env.make.project();
    const pm1 = await env.make.user({ roles: ['PROJECT_MANAGER'] });
    const pm2 = await env.make.user({ roles: ['PROJECT_MANAGER'] });
    const notPm = await env.make.user({ roles: ['REQUESTER'] });
    const path = `/api/projects/${project.id}/managers`;

    expectError(
      await call(admin, 'put', path, { primaryPmId: pm1.id, backupPmId: pm2.id }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call(smStale, 'put', path, { primaryPmId: pm1.id, backupPmId: pm2.id }),
      401,
      'REAUTH_REQUIRED',
    );
    expectError(
      await call(sm, 'put', path, { primaryPmId: pm1.id, backupPmId: pm1.id }),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await call(sm, 'put', path, { primaryPmId: pm1.id, backupPmId: notPm.id }),
      422,
      'RULE_VIOLATION',
    );
    const assigned = await call(sm, 'put', path, { primaryPmId: pm1.id, backupPmId: pm2.id });
    expect(ProjectDto.parse(assigned.body)).toMatchObject({
      primaryPmId: pm1.id,
      backupPmId: pm2.id,
    });
    expect(
      await env.db.notification.count({
        where: { userId: { in: [pm1.id, pm2.id] }, type: 'project.managers_assigned' },
      }),
    ).toBe(2);
  });

  it('members and project scope: a requester sees only its projects (IDOR → 404)', async () => {
    const admin = await actor(['ADMIN']);
    const requester = await actor(['REQUESTER']);
    const mine = await env.make.project();
    const other = await env.make.project();
    expect(
      (await call(admin, 'post', `/api/projects/${mine.id}/members`, { userId: requester.id }))
        .status,
    ).toBe(204);
    expectError(
      await call(admin, 'post', `/api/projects/${mine.id}/members`, { userId: requester.id }),
      409,
      'STATE_CONFLICT',
    );

    const list = body(await call(requester, 'get', '/api/projects'));
    expect(list.items.map((p) => p.id)).toEqual([mine.id]);
    expect((await call(requester, 'get', `/api/projects/${mine.id}`)).status).toBe(200);
    expectError(await call(requester, 'get', `/api/projects/${other.id}`), 404, 'NOT_FOUND');

    expect(
      (await call(admin, 'delete', `/api/projects/${mine.id}/members/${requester.id}`)).status,
    ).toBe(204);
    expect(body(await call(requester, 'get', '/api/projects')).total).toBe(0);
    expect(await auditActions(mine.id)).toEqual(['project.member_added', 'project.member_removed']);
  });

  it('departments: Admin adds, renames and deactivates; everyone reads', async () => {
    const admin = await actor(['ADMIN']);
    const created = await call(admin, 'post', '/api/departments', { name: 'المشتريات' });
    expect(created.status).toBe(201);
    const id = body(created).id;
    expectError(
      await call(admin, 'post', '/api/departments', { name: 'المشتريات' }),
      409,
      'STATE_CONFLICT',
    );
    expect(
      body(await call(admin, 'patch', `/api/departments/${id}`, { isActive: false })).isActive,
    ).toBe(false);
    const requester = await actor(['REQUESTER']);
    expect(body(await call(requester, 'get', '/api/departments')).items.length).toBeGreaterThan(0);
    expect(await auditActions(id)).toEqual(['department.created', 'department.updated']);
  });
});

describe('suppliers (§9.1, D-24, ND-04)', () => {
  it('enters, approves with step-up (not by the creator), and only ACTIVE suppliers are offered', async () => {
    const admin = await actor(['ADMIN']);
    const finance = await actor(['FINANCE_MANAGER'], { reauth: true });
    const created = await call(admin, 'post', '/api/suppliers', {
      name: 'مؤسسة البناء الحديث',
      crNumber: '1010 123456',
      vatNumber: '300000000000003',
      contact: { person: 'خالد', phone: '0500000000' },
    });
    expect(created.status).toBe(201);
    const supplier = SupplierDto.parse(created.body);
    expect(supplier).toMatchObject({ status: 'PENDING_APPROVAL', crNumber: '1010123456' });

    const event = await env.db.outboxEvent.findFirst({
      where: {
        eventType: 'supplier.pending_approval',
        idempotencyKey: { startsWith: `supplier.pending_approval:${supplier.id}` },
      },
    });
    expect(event).not.toBeNull();

    const requester = await actor(['REQUESTER']);
    const lookup = () => call(requester, 'get', '/api/lookups/suppliers');
    expect(body(await lookup()).items.map((i) => i.id)).not.toContain(supplier.id);

    expectError(
      await call(admin, 'post', '/api/suppliers', { name: 'x', vatNumber: '300000000000003' }),
      409,
      'STATE_CONFLICT',
    );
    expectError(
      await call(admin, 'post', `/api/suppliers/${supplier.id}/approve`),
      403,
      'FORBIDDEN',
    );
    const approved = await call(finance, 'post', `/api/suppliers/${supplier.id}/approve`);
    expect(SupplierDto.parse(approved.body).status).toBe('ACTIVE');
    expect(body(await lookup()).items.map((i) => i.id)).toContain(supplier.id);
    expectError(
      await call(finance, 'post', `/api/suppliers/${supplier.id}/approve`),
      409,
      'STATE_CONFLICT',
    );
  });

  it('the person who entered a supplier cannot approve it', async () => {
    const both = await actor(['ADMIN', 'FINANCE_MANAGER'], { reauth: true });
    const supplier = SupplierDto.parse(
      (await call(both, 'post', '/api/suppliers', { name: 'نفس الشخص' })).body,
    );
    expectError(
      await call(both, 'post', `/api/suppliers/${supplier.id}/approve`),
      422,
      'RULE_VIOLATION',
    );
  });

  it('suspends and reactivates with a reason and emits supplier.suspended', async () => {
    const admin = await actor(['ADMIN']);
    const finance = await actor(['FINANCE_MANAGER'], { reauth: true });
    const sm = await actor(['SENIOR_MANAGEMENT'], { reauth: true });
    const supplier = SupplierDto.parse(
      (await call(admin, 'post', '/api/suppliers', { name: 'مورد للإيقاف' })).body,
    );
    await call(finance, 'post', `/api/suppliers/${supplier.id}/approve`);

    expectError(
      await call(sm, 'post', `/api/suppliers/${supplier.id}/suspend`, {}),
      400,
      'VALIDATION_FAILED',
    );
    const suspended = await call(sm, 'post', `/api/suppliers/${supplier.id}/suspend`, {
      reason: 'Quality issues',
    });
    expect(SupplierDto.parse(suspended.body)).toMatchObject({
      status: 'SUSPENDED',
      statusReason: 'Quality issues',
    });
    const event = await env.db.outboxEvent.findFirst({
      where: { eventType: 'supplier.suspended' },
    });
    const payload = event?.payload as
      { recipients: { user_id: string }[]; priority: string } | undefined;
    expect(payload?.priority).toBe('urgent');
    expect(payload?.recipients.map((r) => r.user_id)).toEqual(
      expect.arrayContaining([finance.id, sm.id]),
    );

    const requester = await actor(['REQUESTER']);
    expect(
      body(await call(requester, 'get', '/api/lookups/suppliers')).items.map((i) => i.id),
    ).not.toContain(supplier.id);

    const reactivated = await call(finance, 'post', `/api/suppliers/${supplier.id}/reactivate`, {
      reason: 'Resolved',
    });
    expect(SupplierDto.parse(reactivated.body).status).toBe('ACTIVE');
    expect(await auditActions(supplier.id)).toEqual([
      'supplier.created',
      'supplier.approved',
      'supplier.suspended',
      'supplier.reactivated',
    ]);
    expect((await call(admin, 'delete', `/api/suppliers/${supplier.id}`)).status).toBe(404);
  });

  it('changing CR or VAT sends an approved supplier back to approval; other edits do not; rejected is final', async () => {
    const admin = await actor(['ADMIN']);
    const finance = await actor(['FINANCE_MANAGER'], { reauth: true });
    const supplier = SupplierDto.parse(
      (
        await call(admin, 'post', '/api/suppliers', {
          name: 'مورد التعديل',
          vatNumber: '300000000000099',
        })
      ).body,
    );
    await call(finance, 'post', `/api/suppliers/${supplier.id}/approve`);

    const renamed = await call(admin, 'patch', `/api/suppliers/${supplier.id}`, {
      name: 'مورد التعديل المحدث',
      contact: { phone: '0511111111' },
    });
    expect(SupplierDto.parse(renamed.body).status).toBe('ACTIVE');
    const vat = await call(admin, 'patch', `/api/suppliers/${supplier.id}`, {
      vatNumber: '300000000000098',
    });
    expect(SupplierDto.parse(vat.body)).toMatchObject({
      status: 'PENDING_APPROVAL',
      approvedAt: null,
    });

    const rejected = await call(finance, 'post', `/api/suppliers/${supplier.id}/reject`, {
      reason: 'Unverified VAT',
    });
    expect(SupplierDto.parse(rejected.body).status).toBe('REJECTED');
    expectError(
      await call(admin, 'patch', `/api/suppliers/${supplier.id}`, { name: 'x' }),
      409,
      'STATE_CONFLICT',
    );
  });

  it('editing a supplier leaves request snapshots unchanged (§9.1)', async () => {
    const admin = await actor(['ADMIN']);
    const supplierRow = await env.make.supplier({ createdById: admin.id });
    const project = await env.make.project();
    const department = await env.make.department();
    const requester = await env.make.user();
    const req = await env.make.purchaseRequest({
      requesterId: requester.id,
      projectId: project.id,
      departmentId: department.id,
      supplierId: supplierRow.id,
    });
    const before = await env.db.purchaseRequest.findUniqueOrThrow({ where: { id: req.id } });
    await call(admin, 'patch', `/api/suppliers/${supplierRow.id}`, { name: 'Renamed supplier' });
    const after = await env.db.purchaseRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(after.supplierSnapshot).toEqual(before.supplierSnapshot);
  });

  it('suppliers.read is limited to its roles', async () => {
    const requester = await actor(['REQUESTER']);
    expectError(await call(requester, 'get', '/api/suppliers'), 403, 'FORBIDDEN');
    const auditor = await actor(['AUDITOR']);
    expect((await call(auditor, 'get', '/api/suppliers?status=ACTIVE')).status).toBe(200);
  });
});

describe('audit integrity', () => {
  it('the chain verifies after the A2 flows', async () => {
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });
});
