// A1 integration tests (real PostgreSQL): invite, disable/enable, regular roles, sensitive roles
// through maker-checker admin requests, admin-assisted access links, project reactivation.
// Acceptance: Admin never grants itself a role; a sensitive role is inactive before approval;
// a disabled user loses access at once; every change is audited and notified.
import { AdminRequestDto, ErrorResponse, type Role, UserSummary } from '@naqsh/contracts';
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
import { createAuthModule, createMemoryMailer } from '../index.js';

let env: CoreTestEnv;
let app: Express;
const mailer = createMemoryMailer();

beforeAll(async () => {
  env = await setupCoreDatabase();
  const core = env.deps();
  app = createApp(core, { routes: [...createAuthModule(core, { mailer }).routes] });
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

const call = (who: Actor, method: 'get' | 'post' | 'delete', path: string, body?: object) => {
  const req = request(app)[method](path).set(who.headers);
  return body === undefined ? req : req.send(body);
};

const expectError = (response: request.Response, status: number, code: string) => {
  expect(response.status).toBe(status);
  expect(ErrorResponse.parse(response.body).error.code).toBe(code);
};

const rolesOf = async (userId: string) =>
  (await env.db.userRole.findMany({ where: { userId } })).map((r) => r.role).sort();

const auditActions = async (entityId: string) =>
  (await env.db.auditLog.findMany({ where: { entityId }, orderBy: { seq: 'asc' } })).map(
    (a) => a.action,
  );

describe('users: invite and list', () => {
  it('Admin invites a user with regular roles; duplicates and non-admins are refused', async () => {
    const admin = await actor(['ADMIN']);
    const response = await call(admin, 'post', '/api/users/invitations', {
      email: 'New.Requester@Example.test',
      fullName: 'سارة أحمد',
      roles: ['REQUESTER'],
    });
    expect(response.status).toBe(201);
    const user = UserSummary.parse(response.body);
    expect(user).toMatchObject({
      email: 'new.requester@example.test',
      status: 'INVITED',
      roles: ['REQUESTER'],
    });
    expect(mailer.sent.at(-1)).toMatchObject({
      to: 'new.requester@example.test',
      template: 'invitation',
    });
    expect(await auditActions(user.id)).toEqual(['user.invited']);

    expectError(
      await call(admin, 'post', '/api/users/invitations', {
        email: 'new.requester@example.test',
        fullName: 'x',
      }),
      409,
      'STATE_CONFLICT',
    );
    // Sensitive roles can't be given at invitation (contract allows only regular roles).
    expectError(
      await call(admin, 'post', '/api/users/invitations', {
        email: 'cfo@example.test',
        fullName: 'x',
        roles: ['FINANCE_MANAGER'],
      }),
      400,
      'VALIDATION_FAILED',
    );
    const requester = await actor(['REQUESTER']);
    expectError(
      await call(requester, 'post', '/api/users/invitations', {
        email: 'z@example.test',
        fullName: 'z',
      }),
      403,
      'FORBIDDEN',
    );
  });

  it('lists users with paging and search', async () => {
    const admin = await actor(['ADMIN']);
    await env.make.user({ fullName: 'Zubair Searchable', email: 'zubair@example.test' });
    const page = await call(admin, 'get', '/api/users?q=zubair&pageSize=5');
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ page: 1, pageSize: 5, total: 1 });
    expect((page.body as { items: unknown[] }).items[0]).toMatchObject({
      email: 'zubair@example.test',
    });
  });
});

describe('regular roles (§8.2, D-36)', () => {
  it('assigns and removes regular roles, never to oneself, never a sensitive role', async () => {
    const admin = await actor(['ADMIN']);
    const target = await env.make.user({ roles: ['REQUESTER'] });

    expectError(
      await call(admin, 'post', `/api/users/${admin.id}/roles`, { role: 'REQUESTER' }),
      422,
      'RULE_VIOLATION',
    );
    expect(
      (await call(admin, 'post', `/api/users/${target.id}/roles`, { role: 'PROJECT_MANAGER' }))
        .status,
    ).toBe(204);
    expect(await rolesOf(target.id)).toEqual(['PROJECT_MANAGER', 'REQUESTER']);
    expectError(
      await call(admin, 'post', `/api/users/${target.id}/roles`, { role: 'PROJECT_MANAGER' }),
      409,
      'STATE_CONFLICT',
    );
    expectError(
      await call(admin, 'post', `/api/users/${target.id}/roles`, { role: 'ADMIN' }),
      400,
      'VALIDATION_FAILED',
    );

    expect(
      (await call(admin, 'delete', `/api/users/${target.id}/roles/PROJECT_MANAGER`)).status,
    ).toBe(204);
    expect(await rolesOf(target.id)).toEqual(['REQUESTER']);

    const cfo = await env.make.user({ roles: ['FINANCE_MANAGER'] });
    expectError(
      await call(admin, 'delete', `/api/users/${cfo.id}/roles/FINANCE_MANAGER`),
      422,
      'RULE_VIOLATION',
    );

    expect(await auditActions(target.id)).toEqual(['user.role_granted', 'user.role_removed']);
    const notes = await env.db.notification.findMany({
      where: { userId: target.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(notes.map((n) => n.type)).toEqual(['user.role_granted', 'user.role_removed']);
  });
});

describe('disable and enable', () => {
  it('a disabled user loses access immediately; enabling restores it', async () => {
    const admin = await actor(['ADMIN']);
    const victim = await actor(['REQUESTER']);
    expect((await call(victim, 'get', '/api/lookups/suppliers')).status).toBe(200);

    expectError(
      await call(admin, 'post', `/api/users/${victim.id}/disable`, {}),
      400,
      'VALIDATION_FAILED',
    );
    expect(
      (await call(admin, 'post', `/api/users/${victim.id}/disable`, { reason: 'Left the company' }))
        .status,
    ).toBe(204);
    expectError(await call(victim, 'get', '/api/lookups/suppliers'), 401, 'UNAUTHENTICATED');
    expect(await env.db.session.count({ where: { userId: victim.id, revokedAt: null } })).toBe(0);
    expectError(
      await call(admin, 'post', `/api/users/${victim.id}/disable`, { reason: 'again' }),
      409,
      'STATE_CONFLICT',
    );

    expect((await call(admin, 'post', `/api/users/${victim.id}/enable`)).status).toBe(204);
    // No password was ever set (factory user): back to INVITED until a new link is accepted.
    expect((await env.db.user.findUniqueOrThrow({ where: { id: victim.id } })).status).toBe(
      'INVITED',
    );
    expect(await auditActions(victim.id)).toEqual(['user.disabled', 'user.enabled']);
  });

  it('refuses to disable oneself, so an active admin always remains', async () => {
    const admin = await actor(['ADMIN']);
    expectError(
      await call(admin, 'post', `/api/users/${admin.id}/disable`, { reason: 'x' }),
      422,
      'RULE_VIOLATION',
    );
  });
});

describe('sensitive roles through admin requests (§4.3, D-36, ND-10)', () => {
  it('is not active before approval, and only an SM other than requester and beneficiary may approve, with step-up', async () => {
    const admin = await actor(['ADMIN']);
    const beneficiary = await actor(['REQUESTER']);
    const sm = await actor(['SENIOR_MANAGEMENT']);

    expectError(
      await call(admin, 'post', '/api/admin-requests', {
        type: 'ROLE_GRANT',
        beneficiaryUserId: admin.id,
        role: 'FINANCE_MANAGER',
        reason: 'self',
      }),
      422,
      'RULE_VIOLATION',
    );

    const filed = await call(admin, 'post', '/api/admin-requests', {
      type: 'ROLE_GRANT',
      beneficiaryUserId: beneficiary.id,
      role: 'FINANCE_MANAGER',
      reason: 'Appointed CFO',
    });
    expect(filed.status).toBe(201);
    const pending = AdminRequestDto.parse(filed.body);
    expect(pending.status).toBe('PENDING');
    expect(await rolesOf(beneficiary.id)).toEqual(['REQUESTER']);
    expectError(
      await call(admin, 'post', '/api/admin-requests', {
        type: 'ROLE_GRANT',
        beneficiaryUserId: beneficiary.id,
        role: 'FINANCE_MANAGER',
        reason: 'again',
      }),
      409,
      'STATE_CONFLICT',
    );

    // The admin (maker) can't decide: no permission.
    expectError(
      await call(admin, 'post', `/api/admin-requests/${pending.id}/approve`, {}),
      403,
      'FORBIDDEN',
    );
    // SM without a fresh MFA code: step-up required.
    expectError(
      await call(sm, 'post', `/api/admin-requests/${pending.id}/approve`, {}),
      401,
      'REAUTH_REQUIRED',
    );

    const smFresh = await actor(['SENIOR_MANAGEMENT'], { reauth: true });
    const approved = await call(smFresh, 'post', `/api/admin-requests/${pending.id}/approve`, {});
    expect(approved.status).toBe(200);
    expect(AdminRequestDto.parse(approved.body)).toMatchObject({
      status: 'APPROVED',
      decidedBy: smFresh.id,
    });
    expect(await rolesOf(beneficiary.id)).toEqual(['FINANCE_MANAGER', 'REQUESTER']);
    expectError(
      await call(smFresh, 'post', `/api/admin-requests/${pending.id}/approve`, {}),
      409,
      'STATE_CONFLICT',
    );

    expect(
      await env.db.notification.count({
        where: { userId: beneficiary.id, type: 'user.role_granted' },
      }),
    ).toBe(1);
    expect(
      await env.db.notification.count({
        where: { userId: admin.id, type: 'admin_request.approved' },
      }),
    ).toBe(1);
    expect(
      await env.db.notification.count({ where: { userId: sm.id, type: 'admin_request.created' } }),
    ).toBe(1);
    expect(await auditActions(pending.id)).toEqual([
      'admin_request.created',
      'admin_request.approved',
    ]);
  });

  it('the beneficiary can never approve their own grant, and rejection needs a reason', async () => {
    const admin = await actor(['ADMIN']);
    const smBeneficiary = await actor(['SENIOR_MANAGEMENT'], { reauth: true });
    const filed = AdminRequestDto.parse(
      (
        await call(admin, 'post', '/api/admin-requests', {
          type: 'ROLE_GRANT',
          beneficiaryUserId: smBeneficiary.id,
          role: 'AUDITOR',
          reason: 'Audit coverage',
        })
      ).body,
    );
    expectError(
      await call(smBeneficiary, 'post', `/api/admin-requests/${filed.id}/approve`, {}),
      422,
      'RULE_VIOLATION',
    );

    const otherSm = await actor(['SENIOR_MANAGEMENT'], { reauth: true });
    expectError(
      await call(otherSm, 'post', `/api/admin-requests/${filed.id}/reject`, {}),
      400,
      'VALIDATION_FAILED',
    );
    const rejected = await call(otherSm, 'post', `/api/admin-requests/${filed.id}/reject`, {
      reason: 'Not needed',
    });
    expect(AdminRequestDto.parse(rejected.body).status).toBe('REJECTED');
    expect(await rolesOf(smBeneficiary.id)).toEqual(['SENIOR_MANAGEMENT']);
  });

  it('Admin sees only its own requests; Senior Management sees all', async () => {
    const adminA = await actor(['ADMIN']);
    const adminB = await actor(['ADMIN']);
    const target = await env.make.user();
    await call(adminA, 'post', '/api/admin-requests', {
      type: 'ROLE_GRANT',
      beneficiaryUserId: target.id,
      role: 'CEO',
      reason: 'r',
    });
    const listA = await call(adminA, 'get', '/api/admin-requests');
    const listB = await call(adminB, 'get', '/api/admin-requests');
    expect((listA.body as { total: number }).total).toBe(1);
    expect((listB.body as { total: number }).total).toBe(0);
    const sm = await actor(['SENIOR_MANAGEMENT']);
    const all = await call(sm, 'get', '/api/admin-requests?status=PENDING');
    expect((all.body as { total: number }).total).toBeGreaterThanOrEqual(1);
  });
});

describe('admin-assisted access link (ND-21)', () => {
  it('issues a one-time link, revokes the sessions, and alerts SM for a sensitive role holder', async () => {
    const admin = await actor(['ADMIN']);
    const ceo = await actor(['CEO']);
    const sm = await actor(['SENIOR_MANAGEMENT']);
    expectError(
      await call(admin, 'post', `/api/users/${admin.id}/invitation-link`),
      422,
      'RULE_VIOLATION',
    );
    const response = await call(admin, 'post', `/api/users/${ceo.id}/invitation-link`);
    expect(response.status).toBe(200);
    expect((response.body as { link: string }).link).toMatch(
      new RegExp(`^${APP_ORIGIN}/invite#token=`),
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expectError(await call(ceo, 'get', '/api/lookups/suppliers'), 401, 'UNAUTHENTICATED');
    expect(
      await env.db.notification.count({
        where: { userId: sm.id, type: 'user.access_link_issued' },
      }),
    ).toBe(1);
    expect(await auditActions(ceo.id)).toEqual(['user.access_link_issued']);
  });
});

describe('project reactivation request (§9.2, D-36)', () => {
  it('reactivates an archived project only after SM approval', async () => {
    const admin = await actor(['ADMIN']);
    const project = await env.make.project();
    await env.db.project.update({
      where: { id: project.id },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
    });
    const filed = AdminRequestDto.parse(
      (
        await call(admin, 'post', '/api/admin-requests', {
          type: 'PROJECT_REACTIVATION',
          projectId: project.id,
          reason: 'Phase 2',
        })
      ).body,
    );
    expect((await env.db.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe(
      'ARCHIVED',
    );
    const sm = await actor(['SENIOR_MANAGEMENT'], { reauth: true });
    expect((await call(sm, 'post', `/api/admin-requests/${filed.id}/approve`, {})).status).toBe(
      200,
    );
    expect((await env.db.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe(
      'ACTIVE',
    );
    expect(await auditActions(project.id)).toContain('project.reactivated');
  });
});

describe('audit integrity', () => {
  it('the chain verifies after the A1 flows', async () => {
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });
});
