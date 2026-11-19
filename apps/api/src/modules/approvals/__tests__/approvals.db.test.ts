// C1 + C2 + OD-1 / OD-5 / OD-6 integration tests on a throwaway database (§23.6 C1, C2; owner
// decisions approved 2026-11-18). Everything goes through the real HTTP routes, permission layer,
// step-up check, policy engine and database constraints.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
import { createFilesystemStorage } from '../../../core/index.js';
import { createTestSession } from '../../../core/testing/test-sessions.js';
import { pdf } from '../../attachments/__tests__/samples.js';
import { createAuthModule, createMemoryMailer } from '../../auth/index.js';
import { buildModuleRoutes } from '../../index.js';

let env: CoreTestEnv;
let app: Express;
let storageDir: string;

interface Person {
  id: string;
  headers: Record<string, string>;
}
const person = async (roles: Role[], reauth = true): Promise<Person> => {
  const user = await env.make.user({ roles });
  const session = await createTestSession(env.db, {
    userId: user.id,
    reauthAt: reauth ? new Date() : null,
  });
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
  storageDir = await mkdtemp(join(tmpdir(), 'naqsh-c1-'));
  const core = env.deps();
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, {
    routes: buildModuleRoutes(core, auth.routes, { storage: createFilesystemStorage(storageDir) }),
  });
});

afterAll(async () => {
  await env.teardown();
  await rm(storageDir, { recursive: true, force: true });
});

/** A project with PM, a requester member, a supplier and a ready draft (3 quotations). */
const world = async (options: { unitPrice?: string; budgetExceeded?: boolean } = {}) => {
  const pm = await person(['PROJECT_MANAGER']);
  const requester = await person(['REQUESTER']);
  const admin = await env.make.user({ roles: ['ADMIN'] });
  const project = await env.make.project({ primaryPmId: pm.id, memberIds: [requester.id] });
  const department = await env.make.department();
  const supplier = await env.make.supplier({ createdById: admin.id });
  const pr = await env.make.purchaseRequest({
    requesterId: requester.id,
    projectId: project.id,
    departmentId: department.id,
    supplierId: supplier.id,
    items: [{ quantity: '1', unitPrice: options.unitPrice ?? '1000.00' }],
  });
  await env.db.purchaseRequest.update({
    where: { id: pr.id },
    data: {
      budgetExceeded: options.budgetExceeded ?? false,
      budgetReason: options.budgetExceeded ? 'ارتفاع الأسعار' : null,
    },
  });
  for (let i = 0; i < 3; i += 1) {
    await env.make.requestAttachment({ requestId: pr.id, uploadedById: requester.id });
  }
  return { pm, requester, project, supplier, pr };
};

const current = (requestNo: string) =>
  env.db.purchaseRequest.findUniqueOrThrow({ where: { requestNo } });

const submit = async (who: Person, requestNo: string) =>
  request(app)
    .post(`/api/requests/${requestNo}/submit`)
    .set(who.headers)
    .send({ version: (await current(requestNo)).version });

const pendingStep = async (requestNo: string) =>
  env.db.approvalStep.findFirstOrThrow({
    where: { status: 'PENDING', cycle: { status: 'ACTIVE', request: { requestNo } } },
  });

const decide = async (who: Person, requestNo: string, body: Record<string, unknown>) => {
  const step = await pendingStep(requestNo);
  return request(app)
    .post(`/api/approvals/steps/${step.id}/decision`)
    .set(who.headers)
    .send({ version: (await current(requestNo)).version, ...body });
};

describe('C1 submission (§6.3)', () => {
  it('refuses a request without three quotations or a budget answer, with field reasons', async () => {
    const w = await world();
    await env.db.attachment.updateMany({
      where: { requestId: w.pr.id },
      data: {
        status: 'VOIDED',
        voidReason: 'test',
        voidedById: w.requester.id,
        voidedAt: new Date(),
      },
    });
    const r = await submit(w.requester, w.pr.requestNo);
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain('attachments');
  });

  it('opens cycle 1 with a snapshot, assigns the PM and writes the audit entry and events', async () => {
    const w = await world();
    const r = await submit(w.requester, w.pr.requestNo);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'PENDING_APPROVAL' });
    const cycle = await env.db.approvalCycle.findFirstOrThrow({
      where: { requestId: w.pr.id },
      include: { steps: true },
    });
    expect(cycle).toMatchObject({ cycleNo: 1, status: 'ACTIVE', policyCode: 'FIN-POL-007' });
    expect(cycle.steps.map((s) => [s.requiredAuthority, s.status])).toEqual([['PM', 'PENDING']]);
    expect((cycle.requestSnapshot as { attachments: unknown[] }).attachments).toHaveLength(3);
    const events = await env.db.outboxEvent.findMany({
      where: { idempotencyKey: { contains: cycle.id } },
    });
    expect(events.map((e) => e.eventType)).toContain('request.submitted');
    const inbox = await request(app).get('/api/approvals/inbox').set(w.pm.headers);
    expect(
      (inbox.body as { items: { requestNo: string }[] }).items.map((i) => i.requestNo),
    ).toContain(w.pr.requestNo);
  });

  it('only the requester submits; others get 404', async () => {
    const w = await world();
    const other = await person(['REQUESTER']);
    expect((await submit(other, w.pr.requestNo)).status).toBe(404);
  });
});

describe('C1 decisions (§7.4)', () => {
  it('refuses self-approval, a stale version and a non-holder; approves once (409 on the second)', async () => {
    const w = await world();
    await submit(w.requester, w.pr.requestNo);
    const step = await pendingStep(w.pr.requestNo);
    const version = (await current(w.pr.requestNo)).version;
    const self = await request(app)
      .post(`/api/approvals/steps/${step.id}/decision`)
      .set(w.requester.headers)
      .send({ version, decision: 'APPROVED' });
    expect(self.status).toBe(403);
    const outsider = await person(['PROJECT_MANAGER']);
    expect(
      (
        await request(app)
          .post(`/api/approvals/steps/${step.id}/decision`)
          .set(outsider.headers)
          .send({ version, decision: 'APPROVED' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/approvals/steps/${step.id}/decision`)
          .set(w.pm.headers)
          .send({ version: version - 1, decision: 'APPROVED' })
      ).status,
    ).toBe(409);
    const ok = await request(app)
      .post(`/api/approvals/steps/${step.id}/decision`)
      .set(w.pm.headers)
      .send({ version, decision: 'APPROVED', priorityDecision: 'URGENT' });
    expect(ok.status).toBe(200);
    expect((await current(w.pr.requestNo)).status).toBe('APPROVED');
    expect((await current(w.pr.requestNo)).priority).toBe('URGENT');
    const again = await request(app)
      .post(`/api/approvals/steps/${step.id}/decision`)
      .set(w.pm.headers)
      .send({ version, decision: 'APPROVED' });
    expect(again.status).toBe(409);
  });

  it('needs step-up for a decision', async () => {
    const w = await world();
    await submit(w.requester, w.pr.requestNo);
    const stale = await person(['PROJECT_MANAGER'], false);
    await env.db.project.update({ where: { id: w.project.id }, data: { primaryPmId: stale.id } });
    const r = await decide(stale, w.pr.requestNo, { decision: 'APPROVED' });
    expect(r.status).toBe(401);
  });

  it('rejection needs a reason; resubmission opens cycle 2 and keeps cycle 1 frozen', async () => {
    const w = await world();
    await submit(w.requester, w.pr.requestNo);
    expect((await decide(w.pm, w.pr.requestNo, { decision: 'REJECTED' })).status).toBe(400);
    expect(
      (await decide(w.pm, w.pr.requestNo, { decision: 'REJECTED', comment: 'العروض قديمة' }))
        .status,
    ).toBe(200);
    expect((await current(w.pr.requestNo)).status).toBe('REJECTED');
    expect((await submit(w.requester, w.pr.requestNo)).status).toBe(200);
    const cycles = await env.db.approvalCycle.findMany({
      where: { requestId: w.pr.id },
      orderBy: { cycleNo: 'asc' },
    });
    expect(cycles.map((c) => [c.cycleNo, c.status])).toEqual([
      [1, 'REJECTED'],
      [2, 'ACTIVE'],
    ]);
    // §7.1: a closed cycle can't be changed, even by the table owner.
    await expect(
      env.admin.query(`UPDATE approval_cycles SET policy_version = 'x' WHERE id = $1`, [
        cycles[0]?.id,
      ]),
    ).rejects.toThrow(/closed/);
    const timeline = await request(app)
      .get(`/api/requests/${w.pr.requestNo}/timeline`)
      .set(w.requester.headers);
    expect((timeline.body as { cycles: unknown[] }).cycles).toHaveLength(2);
  });

  it('withdraw for editing closes the cycle as WITHDRAWN and returns the request to DRAFT', async () => {
    const w = await world();
    await submit(w.requester, w.pr.requestNo);
    const r = await request(app)
      .post(`/api/requests/${w.pr.requestNo}/withdraw`)
      .set(w.requester.headers)
      .send({ version: (await current(w.pr.requestNo)).version });
    expect(r.status).toBe(200);
    expect((await current(w.pr.requestNo)).status).toBe('DRAFT');
    const cycle = await env.db.approvalCycle.findFirstOrThrow({ where: { requestId: w.pr.id } });
    expect(cycle.status).toBe('WITHDRAWN');
  });

  it('a suspended supplier blocks approval but not rejection (D-23, ND-39)', async () => {
    const w = await world();
    await submit(w.requester, w.pr.requestNo);
    await env.db.supplier.update({
      where: { id: w.supplier.id },
      data: { status: 'SUSPENDED', statusReason: 'test' },
    });
    expect((await decide(w.pm, w.pr.requestNo, { decision: 'APPROVED' })).status).toBe(422);
    expect(
      (await decide(w.pm, w.pr.requestNo, { decision: 'REJECTED', comment: 'المورد موقوف' }))
        .status,
    ).toBe(200);
  });

  it('post-approval cancel by Finance with a reason; the requester cannot', async () => {
    const w = await world();
    await submit(w.requester, w.pr.requestNo);
    await decide(w.pm, w.pr.requestNo, { decision: 'APPROVED' });
    const body = async () => ({
      version: (await current(w.pr.requestNo)).version,
      reason: 'أُلغي المشروع',
    });
    expect(
      (
        await request(app)
          .post(`/api/requests/${w.pr.requestNo}/cancel-approved`)
          .set(w.requester.headers)
          .send(await body())
      ).status,
    ).toBe(403);
    const fm = await person(['FINANCE_MANAGER']);
    const r = await request(app)
      .post(`/api/requests/${w.pr.requestNo}/cancel-approved`)
      .set(fm.headers)
      .send(await body());
    expect(r.status).toBe(200);
    expect((await current(w.pr.requestNo)).cancelledAfterApproval).toBe(true);
  });
});

describe('OD-1 (option B): a PM budget-flag correction adds steps, never removes one', () => {
  it('"no" → "yes" below 10,000 adds FINANCE and CEO; they decide; audit records the correction', async () => {
    const w = await world({ unitPrice: '1000.00', budgetExceeded: false });
    const fm = await person(['FINANCE_MANAGER']);
    const ceo = await person(['CEO']);
    await submit(w.requester, w.pr.requestNo);
    const r = await decide(w.pm, w.pr.requestNo, {
      decision: 'APPROVED',
      budgetExceededCorrection: true,
    });
    expect(r.status).toBe(200);
    const steps = (
      r.body as {
        steps: { requiredAuthority: string; status: string; addedByCorrection: boolean }[];
      }
    ).steps;
    expect(steps.map((s) => [s.requiredAuthority, s.status, s.addedByCorrection])).toEqual([
      ['PM', 'APPROVED', false],
      ['FINANCE', 'PENDING', true],
      ['CEO', 'WAITING', true],
    ]);
    expect((await current(w.pr.requestNo)).status).toBe('PENDING_APPROVAL');
    const audit = await env.db.auditLog.findFirst({
      where: {
        action: 'approval.budget_flag_corrected',
        entityId: (await env.db.approvalCycle.findFirstOrThrow({ where: { requestId: w.pr.id } }))
          .id,
      },
    });
    expect(audit?.changes).toMatchObject({
      from: false,
      to: true,
      steps_added: ['FINANCE', 'CEO'],
    });
    expect((await decide(fm, w.pr.requestNo, { decision: 'APPROVED' })).status).toBe(200);
    expect((await decide(ceo, w.pr.requestNo, { decision: 'APPROVED' })).status).toBe(200);
    expect((await current(w.pr.requestNo)).status).toBe('APPROVED');
  });

  it('"yes" → "no" is recorded but every required step stays', async () => {
    const w = await world({ unitPrice: '1000.00', budgetExceeded: true });
    await person(['FINANCE_MANAGER']);
    await submit(w.requester, w.pr.requestNo);
    const r = await decide(w.pm, w.pr.requestNo, {
      decision: 'APPROVED',
      budgetExceededCorrection: false,
    });
    expect(r.status).toBe(200);
    const steps = (
      r.body as { steps: { requiredAuthority: string; budgetFlagCorrection: boolean | null }[] }
    ).steps;
    expect(steps.map((s) => s.requiredAuthority)).toEqual(['PM', 'FINANCE', 'CEO']);
    expect(steps[0]?.budgetFlagCorrection).toBe(false);
  });

  it('only the PM step may correct, and only with an approval', async () => {
    const w = await world({ unitPrice: '20000.00', budgetExceeded: false });
    const fm = await person(['FINANCE_MANAGER']);
    await submit(w.requester, w.pr.requestNo);
    expect(
      (
        await decide(w.pm, w.pr.requestNo, {
          decision: 'REJECTED',
          comment: 'x',
          budgetExceededCorrection: true,
        })
      ).status,
    ).toBe(400);
    await decide(w.pm, w.pr.requestNo, { decision: 'APPROVED' });
    expect(
      (await decide(fm, w.pr.requestNo, { decision: 'APPROVED', budgetExceededCorrection: true }))
        .status,
    ).toBe(422);
  });
});

describe('C2 delegations (§7.5)', () => {
  const createDelegation = (who: Person, fields: Record<string, string>) => {
    let r = request(app).post('/api/delegations').set(who.headers);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r.attach('file', pdf(), 'تفويض.pdf');
  };
  const window = () => ({
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    endsAt: new Date(Date.now() + 7 * 24 * 3_600_000).toISOString(),
  });

  it('FM delegates FINANCE; SM (not the delegate) approves; the delegate decides acting for the FM', async () => {
    const w = await world({ unitPrice: '20000.00' });
    const fm = await person(['FINANCE_MANAGER']);
    const deputy = await person(['DEPUTY_CEO']);
    const sm = await person(['SENIOR_MANAGEMENT']);
    const created = await createDelegation(fm, {
      delegateId: deputy.id,
      authority: 'FINANCE',
      ...window(),
    });
    expect(created.status).toBe(201);
    const id = (created.body as { id: string }).id;
    // The delegate can't approve their own delegation even with SM (D-15).
    const smDelegate = await person(['SENIOR_MANAGEMENT', 'PROJECT_MANAGER']);
    const self = await createDelegation(w.pm, {
      delegateId: smDelegate.id,
      authority: 'PM',
      projectIds: w.project.id,
      ...window(),
    });
    expect(self.status).toBe(201);
    expect(
      (
        await request(app)
          .post(`/api/delegations/${(self.body as { id: string }).id}/approve`)
          .set(smDelegate.headers)
      ).status,
    ).toBe(422);
    expect((await request(app).post(`/api/delegations/${id}/approve`).set(sm.headers)).status).toBe(
      200,
    );

    await submit(w.requester, w.pr.requestNo);
    await decide(w.pm, w.pr.requestNo, { decision: 'APPROVED' });
    const inbox = await request(app).get('/api/approvals/inbox').set(deputy.headers);
    expect((inbox.body as { items: { badges: string[] }[] }).items[0]?.badges).toContain(
      'ACTING_FOR',
    );
    const r = await decide(deputy, w.pr.requestNo, { decision: 'APPROVED' });
    expect(r.status).toBe(200);
    const step = (
      r.body as {
        steps: {
          requiredAuthority: string;
          actingForUserId: string | null;
          delegationId: string | null;
        }[];
      }
    ).steps.find((s) => s.requiredAuthority === 'FINANCE');
    expect(step).toMatchObject({ actingForUserId: fm.id, delegationId: id });
    const audit = await env.db.auditLog.findFirst({
      where: { action: 'approval.step_approved', delegationId: id },
    });
    expect(audit?.actorType).toBe('DELEGATE');
  });

  it('ending early removes the authority at once; overlap and missing authority are refused', async () => {
    const fm = await person(['FINANCE_MANAGER']);
    const a = await person(['REQUESTER']);
    const b = await person(['REQUESTER']);
    const sm = await person(['SENIOR_MANAGEMENT']);
    // A later window, so it does not overlap the approved FINANCE delegation of the test above
    // (overlap is per authority, whoever the delegator is: §7.5).
    const later = {
      startsAt: new Date(Date.now() + 30 * 24 * 3_600_000).toISOString(),
      endsAt: new Date(Date.now() + 37 * 24 * 3_600_000).toISOString(),
    };
    const first = await createDelegation(fm, { delegateId: a.id, authority: 'FINANCE', ...later });
    expect(first.status).toBe(201);
    const id = (first.body as { id: string }).id;
    expect((await request(app).post(`/api/delegations/${id}/approve`).set(sm.headers)).status).toBe(
      200,
    );
    const overlap = await createDelegation(fm, {
      delegateId: b.id,
      authority: 'FINANCE',
      ...later,
    });
    expect(overlap.status).toBe(422);
    const notHolder = await createDelegation(a, { delegateId: b.id, authority: 'CEO', ...later });
    expect([403, 422]).toContain(notHolder.status);
    const end = await request(app)
      .post(`/api/delegations/${id}/end`)
      .set(fm.headers)
      .send({ reason: 'عاد من الإجازة' });
    expect(end.status).toBe(200);
    expect(end.body as { status: string; effective: boolean }).toMatchObject({
      status: 'ENDED_EARLY',
      effective: false,
    });
  });
});

describe('OD-5: sensitive-role revocation (maker-checker)', () => {
  it('Admin requests; the requester cannot decide; SM approves and the role is removed (audited)', async () => {
    const admin = await person(['ADMIN']);
    const target = await person(['AUDITOR']);
    const sm = await person(['SENIOR_MANAGEMENT']);
    expect(
      (await request(app).delete(`/api/users/${target.id}/roles/AUDITOR`).set(admin.headers))
        .status,
    ).toBe(422);
    const filed = await request(app).post('/api/admin-requests').set(admin.headers).send({
      type: 'ROLE_REVOCATION',
      beneficiaryUserId: target.id,
      role: 'AUDITOR',
      reason: 'انتهى التكليف',
    });
    expect(filed.status).toBe(201);
    const id = (filed.body as { id: string }).id;
    expect(
      (await request(app).post(`/api/admin-requests/${id}/approve`).set(admin.headers).send({}))
        .status,
    ).toBe(403);
    expect(
      (await request(app).post(`/api/admin-requests/${id}/approve`).set(target.headers).send({}))
        .status,
    ).toBe(403);
    const ok = await request(app)
      .post(`/api/admin-requests/${id}/approve`)
      .set(sm.headers)
      .send({});
    expect(ok.status).toBe(200);
    const roles = await env.db.userRole.findMany({ where: { userId: target.id } });
    expect(roles.map((r) => r.role)).not.toContain('AUDITOR');
    expect(
      await env.db.auditLog.count({ where: { action: 'user.role_revoked', entityId: target.id } }),
    ).toBe(1);
  });

  it('a Senior Management member who is the beneficiary cannot decide their own revocation', async () => {
    const admin = await person(['ADMIN']);
    const smTarget = await person(['SENIOR_MANAGEMENT']);
    const filed = await request(app).post('/api/admin-requests').set(admin.headers).send({
      type: 'ROLE_REVOCATION',
      beneficiaryUserId: smTarget.id,
      role: 'SENIOR_MANAGEMENT',
      reason: 'x',
    });
    const id = (filed.body as { id: string }).id;
    const r = await request(app)
      .post(`/api/admin-requests/${id}/approve`)
      .set(smTarget.headers)
      .send({});
    expect([403, 422]).toContain(r.status);
    expect(
      await env.db.userRole.count({ where: { userId: smTarget.id, role: 'SENIOR_MANAGEMENT' } }),
    ).toBe(1);
  });
});

describe('OD-6: retention review, legal hold and disposal decision', () => {
  const eligible = async () => {
    const owner = await env.make.user();
    const row = await env.db.retentionReview.create({
      data: { entityType: 'purchase_request', entityId: owner.id, eligibleAt: new Date() },
    });
    return row.id;
  };

  it('Auditor reviews and holds; SM cannot approve while held; approval after lifting; hold withdraws approval', async () => {
    const auditor = await person(['AUDITOR']);
    const sm = await person(['SENIOR_MANAGEMENT']);
    const requester = await person(['REQUESTER']);
    const id = await eligible();
    const base = `/api/retention-reviews/${id}`;
    expect((await request(app).get('/api/retention-reviews').set(requester.headers)).status).toBe(
      403,
    );
    expect(
      (
        await request(app)
          .post(`${base}/disposal-decision`)
          .set(sm.headers)
          .send({ decision: 'APPROVED', reason: 'x' })
      ).status,
    ).toBe(422);
    expect((await request(app).post(`${base}/review`).set(sm.headers).send({})).status).toBe(403);
    expect((await request(app).post(`${base}/review`).set(auditor.headers).send({})).status).toBe(
      200,
    );
    expect(
      (
        await request(app)
          .post(`${base}/legal-hold`)
          .set(auditor.headers)
          .send({ legalHold: true, reason: 'نزاع قائم' })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post(`${base}/disposal-decision`)
          .set(sm.headers)
          .send({ decision: 'APPROVED', reason: 'انتهت المدة' })
      ).status,
    ).toBe(422);
    await request(app)
      .post(`${base}/legal-hold`)
      .set(auditor.headers)
      .send({ legalHold: false, reason: 'انتهى النزاع' });
    const approved = await request(app)
      .post(`${base}/disposal-decision`)
      .set(sm.headers)
      .send({ decision: 'APPROVED', reason: 'انتهت المدة' });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ disposalDecision: 'APPROVED', disposalEnabled: false });
    const held = await request(app)
      .post(`${base}/legal-hold`)
      .set(auditor.headers)
      .send({ legalHold: true, reason: 'تدقيق خارجي' });
    expect(held.body).toMatchObject({ legalHold: true, disposalDecision: null });
    // The database refuses an approved disposal on a held record whatever the code does.
    await expect(
      env.admin.query(
        `UPDATE retention_reviews SET disposal_decision = 'APPROVED', disposal_decided_by = $2,
           disposal_decided_at = now(), disposal_decision_reason = 'x' WHERE id = $1`,
        [id, sm.id],
      ),
    ).rejects.toThrow(/hold_blocks_disposal/);
    const actions = (
      await env.db.auditLog.findMany({ where: { entityId: id }, orderBy: { seq: 'asc' } })
    ).map((a) => a.action);
    expect(actions).toEqual([
      'retention.reviewed',
      'retention.legal_hold_placed',
      'retention.legal_hold_lifted',
      'retention.disposal_approved',
      'retention.legal_hold_placed',
    ]);
  });
});

describe('policy v2.1: Finance threshold 7,500 (submission builds the chain)', () => {
  it.each([
    ['7499.99', ['PM']],
    ['7500.00', ['PM', 'FINANCE']],
    ['7500.01', ['PM', 'FINANCE']],
  ])('%s SAR → %j', async (unitPrice, chain) => {
    const w = await world({ unitPrice });
    expect((await submit(w.requester, w.pr.requestNo)).status).toBe(200);
    const cycle = await env.db.approvalCycle.findFirstOrThrow({
      where: { requestId: w.pr.id },
      include: { steps: { orderBy: { stepOrder: 'asc' } } },
    });
    expect(cycle.policyVersion).toBe('2.1');
    expect(cycle.steps.map((s) => s.requiredAuthority)).toEqual(chain);
  });
});

describe('policy v2.1: joint CEO + Deputy CEO approval from 300,000', () => {
  type Auth = 'CEO' | 'DEPUTY_CEO';
  const stepFor = (requestNo: string, authority: Auth) =>
    env.db.approvalStep.findFirstOrThrow({
      where: { requiredAuthority: authority, cycle: { status: 'ACTIVE', request: { requestNo } } },
    });
  const decideOn = async (
    who: Person,
    requestNo: string,
    authority: Auth,
    body: Record<string, unknown>,
  ) => {
    const step = await stepFor(requestNo, authority);
    return request(app)
      .post(`/api/approvals/steps/${step.id}/decision`)
      .set(who.headers)
      .send({ version: (await current(requestNo)).version, ...body });
  };
  /** A 300,000 request approved by PM and Finance: both executive steps pending. */
  const atExecutives = async () => {
    const w = await world({ unitPrice: '300000.00' });
    const fm = await person(['FINANCE_MANAGER']);
    await submit(w.requester, w.pr.requestNo);
    expect((await decide(w.pm, w.pr.requestNo, { decision: 'APPROVED' })).status).toBe(200);
    expect((await decide(fm, w.pr.requestNo, { decision: 'APPROVED' })).status).toBe(200);
    return w;
  };
  const sign = (who: Person, fields: Record<string, string>) => {
    let r = request(app).post('/api/delegations').set(who.headers);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r.attach('file', pdf(), 'تفويض.pdf');
  };

  it('299,999.99 has no Deputy CEO step; 300,000.00 and 300,000.01 have both, in one stage', async () => {
    const cases: [string, boolean][] = [
      ['299999.99', false],
      ['300000.00', true],
      ['300000.01', true],
    ];
    for (const [unitPrice, hasDeputy] of cases) {
      const w = await world({ unitPrice });
      await submit(w.requester, w.pr.requestNo);
      const steps = await env.db.approvalStep.findMany({
        where: { cycle: { requestId: w.pr.id } },
      });
      expect(steps.some((s) => s.requiredAuthority === 'DEPUTY_CEO')).toBe(hasDeputy);
      if (hasDeputy) {
        const ceo = steps.find((s) => s.requiredAuthority === 'CEO');
        const dep = steps.find((s) => s.requiredAuthority === 'DEPUTY_CEO');
        expect(ceo?.stage).toBe(dep?.stage);
      }
    }
  });

  it.each<[string, Auth, Auth]>([
    ['CEO first', 'CEO', 'DEPUTY_CEO'],
    ['Deputy CEO first', 'DEPUTY_CEO', 'CEO'],
  ])(
    '%s: one approval alone is insufficient; two distinct people complete it',
    async (_l, a, b) => {
      const w = await atExecutives();
      const ceo = await person(['CEO']);
      const deputy = await person(['DEPUTY_CEO']);
      const who = (auth: Auth) => (auth === 'CEO' ? ceo : deputy);
      const steps = await env.db.approvalStep.findMany({
        where: { cycle: { requestId: w.pr.id }, requiredAuthority: { in: ['CEO', 'DEPUTY_CEO'] } },
      });
      expect(steps.every((s) => s.status === 'PENDING')).toBe(true);
      expect((await decideOn(who(a), w.pr.requestNo, a, { decision: 'APPROVED' })).status).toBe(
        200,
      );
      expect((await current(w.pr.requestNo)).status).toBe('PENDING_APPROVAL');
      expect((await decideOn(who(b), w.pr.requestNo, b, { decision: 'APPROVED' })).status).toBe(
        200,
      );
      expect((await current(w.pr.requestNo)).status).toBe('APPROVED');
      const audit = await env.db.auditLog.findMany({
        where: { action: 'approval.step_approved', entityId: { in: steps.map((s) => s.id) } },
      });
      expect(new Set(audit.map((x) => x.actorUserId))).toEqual(new Set([ceo.id, deputy.id]));
    },
  );

  it('the same person can never satisfy both: a holder of both roles is refused the second step', async () => {
    const w = await atExecutives();
    const both = await person(['CEO', 'DEPUTY_CEO']);
    expect((await decideOn(both, w.pr.requestNo, 'CEO', { decision: 'APPROVED' })).status).toBe(
      200,
    );
    const second = await decideOn(both, w.pr.requestNo, 'DEPUTY_CEO', { decision: 'APPROVED' });
    expect(second.status).toBe(422);
    expect((await current(w.pr.requestNo)).status).toBe('PENDING_APPROVAL');
  });

  it('delegation cannot bypass it, and the Deputy CEO approval is not delegable', async () => {
    const w = await atExecutives();
    const ceo = await person(['CEO']);
    const deputy = await person(['DEPUTY_CEO']);
    const sm = await person(['SENIOR_MANAGEMENT']);
    const window = {
      startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    // Isolation: no other approved CEO delegation may overlap this one (§7.5).
    await env.db.delegation.updateMany({
      where: { authority: 'CEO', status: 'APPROVED' },
      data: {
        status: 'ENDED_EARLY',
        endedEarlyAt: new Date(),
        endedEarlyById: sm.id,
        endedEarlyReason: 'test isolation',
      },
    });
    const d = await sign(ceo, { delegateId: deputy.id, authority: 'CEO', ...window });
    expect(d.status).toBe(201);
    const id = (d.body as { id: string }).id;
    expect((await request(app).post(`/api/delegations/${id}/approve`).set(sm.headers)).status).toBe(
      200,
    );
    expect(
      (await decideOn(deputy, w.pr.requestNo, 'DEPUTY_CEO', { decision: 'APPROVED' })).status,
    ).toBe(200);
    const bypass = await decideOn(deputy, w.pr.requestNo, 'CEO', { decision: 'APPROVED' });
    expect(bypass.status).toBe(422);
    expect((await current(w.pr.requestNo)).status).toBe('PENDING_APPROVAL');
    const notDelegable = await sign(deputy, {
      delegateId: ceo.id,
      authority: 'DEPUTY_CEO',
      ...window,
    });
    expect([400, 403]).toContain(notDelegable.status);
  });

  it('a rejection by either executive rejects the request; a stale version is refused (409)', async () => {
    const w = await atExecutives();
    const ceo = await person(['CEO']);
    const deputy = await person(['DEPUTY_CEO']);
    const step = await stepFor(w.pr.requestNo, 'CEO');
    const stale = await request(app)
      .post(`/api/approvals/steps/${step.id}/decision`)
      .set(ceo.headers)
      .send({ version: (await current(w.pr.requestNo)).version - 1, decision: 'APPROVED' });
    expect(stale.status).toBe(409);
    const rejected = await decideOn(deputy, w.pr.requestNo, 'DEPUTY_CEO', {
      decision: 'REJECTED',
      comment: 'غير مبرر',
    });
    expect(rejected.status).toBe(200);
    expect((await current(w.pr.requestNo)).status).toBe('REJECTED');
    expect((await env.db.approvalStep.findUniqueOrThrow({ where: { id: step.id } })).status).toBe(
      'CLOSED',
    );
  });

  it('OD-1 with the joint tier: a correction adds and removes nothing; both executives still required', async () => {
    const w = await world({ unitPrice: '300000.00', budgetExceeded: false });
    await person(['FINANCE_MANAGER']);
    await submit(w.requester, w.pr.requestNo);
    const r = await decide(w.pm, w.pr.requestNo, {
      decision: 'APPROVED',
      budgetExceededCorrection: true,
    });
    expect(r.status).toBe(200);
    const steps = (r.body as { steps: { requiredAuthority: string; addedByCorrection: boolean }[] })
      .steps;
    expect(steps.map((s) => s.requiredAuthority)).toEqual(['PM', 'FINANCE', 'CEO', 'DEPUTY_CEO']);
    expect(steps.some((s) => s.addedByCorrection)).toBe(false);
  });

  it('OD-1 below 7,500: a correction adds Finance and CEO, never a Deputy CEO step', async () => {
    const w = await world({ unitPrice: '5000.00', budgetExceeded: false });
    await submit(w.requester, w.pr.requestNo);
    const r = await decide(w.pm, w.pr.requestNo, {
      decision: 'APPROVED',
      budgetExceededCorrection: true,
    });
    const steps = (r.body as { steps: { requiredAuthority: string }[] }).steps;
    expect(steps.map((s) => s.requiredAuthority)).toEqual(['PM', 'FINANCE', 'CEO']);
  });
});
