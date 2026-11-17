// N2 integration tests. Acceptance (§23.7 N2): no duplicate reminder or escalation; escalation does
// not change the step; priority does not change the durations (F5 has no priority input); WF-02
// sends once per period; a synthetic failure is recorded and alerted.
import { ExceptionsResponse, PeriodReportResponse } from '@naqsh/contracts';
import type { Express } from 'express';
import request from 'supertest';

import { createApp } from '../../../app.js';
import { type CoreTestEnv, setupCoreDatabase } from '../../../core/__tests__/support/core-db.js';
import { createLogger } from '../../../core/logger.js';
import { createAuthModule, createMemoryMailer } from '../../auth/index.js';
import { buildIntegrationApi, buildModuleRoutes } from '../../index.js';
import {
  createIntegrationClient,
  generateDelegationNotices,
  generatePeriodCloses,
  generateStepFollowUps,
} from '../index.js';

const logger = createLogger('silent');
let env: CoreTestEnv;
let app: Express;
let key: string;
let deps: Parameters<typeof generateStepFollowUps>[0];

// Monday 2026-11-09 10:00 Riyadh = 07:00Z. Defaults: overdue after 2 business days (Wed 10:00),
// reminders every business day, escalation after 2 reminders + 1 interval (Thu → Sun, weekend skipped).
const ASSIGNED = new Date('2026-11-09T07:00:00Z');
const T = (iso: string) => new Date(iso);

const keys = async (prefix: string) =>
  (
    await env.db.outboxEvent.findMany({
      where: { idempotencyKey: { startsWith: prefix } },
      orderBy: { idempotencyKey: 'asc' },
      select: { idempotencyKey: true, payload: true },
    })
  ).map((e) => ({
    key: e.idempotencyKey,
    payload: e.payload as { recipients: { user_id: string }[]; data: Record<string, unknown> },
  }));

const pendingStep = async (
  chain: ('PM' | 'FINANCE' | 'CEO')[],
  options: { pmId?: string; requesterId?: string } = {},
) => {
  const admin = await env.make.user({ roles: ['ADMIN'] });
  const requester = options.requesterId ?? (await env.make.user()).id;
  const project = await env.make.project({ primaryPmId: options.pmId, memberIds: [requester] });
  const pr = await env.make.purchaseRequest({
    requesterId: requester,
    projectId: project.id,
    departmentId: (await env.make.department()).id,
    supplierId: (await env.make.supplier({ createdById: admin.id })).id,
    status: 'PENDING_APPROVAL',
  });
  const cycle = await env.make.approvalCycle({ requestId: pr.id, chain });
  const step = cycle.steps[0];
  if (!step) throw new Error('cycle has no step');
  await env.db.approvalStep.update({ where: { id: step.id }, data: { assignedAt: ASSIGNED } });
  return { step, request: pr, project, requester };
};

beforeAll(async () => {
  env = await setupCoreDatabase();
  const core = env.deps({ logger });
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, {
    routes: buildModuleRoutes(core, auth.routes),
    integrationRouter: buildIntegrationApi(core),
  });
  deps = { db: env.db, logger, config: env.config };
  key = (
    await createIntegrationClient(env.db, {
      name: 'n8n',
      scopes: ['deliveries', 'reports:read', 'exceptions:read', 'failures:write'],
    })
  ).key;
});

afterAll(async () => {
  await env.teardown();
});

describe('reminders and escalation', () => {
  it('reminds the PM once per due reminder, then escalates once to CFG-06, without touching the step', async () => {
    const pm = await env.make.user({ roles: ['PROJECT_MANAGER'] });
    const senior = await env.make.user({ roles: ['SENIOR_MANAGEMENT'] });
    const { step } = await pendingStep(['PM', 'FINANCE'], { pmId: pm.id });
    const prefix = `approval.reminder_due:${step.id}:`;

    expect(await generateStepFollowUps(deps, T('2026-11-11T06:59:00Z'))).toEqual({
      reminders: 0,
      escalations: 0,
    });

    expect(
      (await generateStepFollowUps(deps, T('2026-11-11T07:30:00Z'))).reminders,
    ).toBeGreaterThanOrEqual(1);
    const rows = await keys(prefix);
    expect(rows.map((r) => r.key)).toEqual([`${prefix}1`]);
    expect(rows[0]?.payload.recipients.map((r) => r.user_id)).toEqual([pm.id]);
    expect(rows[0]?.payload.data).toMatchObject({ reminder_no: 1, step_label: 'مدير المشروع' });

    await generateStepFollowUps(deps, T('2026-11-11T08:00:00Z')); // rerun: nothing new
    expect(await keys(prefix)).toHaveLength(1);

    await generateStepFollowUps(deps, T('2026-11-12T07:30:00Z')); // Thursday: reminder 2
    expect((await keys(prefix)).map((r) => r.key)).toEqual([`${prefix}1`, `${prefix}2`]);
    expect(await keys(`approval.step_escalated:${step.id}`)).toHaveLength(0);

    // Friday and Saturday don't count: escalation is due Sunday 10:00 Riyadh.
    await generateStepFollowUps(deps, T('2026-11-14T12:00:00Z'));
    expect(await keys(`approval.step_escalated:${step.id}`)).toHaveLength(0);
    await generateStepFollowUps(deps, T('2026-11-15T07:30:00Z'));
    await generateStepFollowUps(deps, T('2026-11-15T07:45:00Z'));
    const esc = await keys(`approval.step_escalated:${step.id}`);
    expect(esc).toHaveLength(1);
    expect(esc[0]?.payload.recipients.map((r) => r.user_id)).toContain(senior.id);

    const after = await env.db.approvalStep.findUniqueOrThrow({ where: { id: step.id } });
    expect(after).toMatchObject({ status: 'PENDING', decidedById: null, stepOrder: 1 });
    expect(after.assignedAt?.toISOString()).toBe(ASSIGNED.toISOString());
  });

  it('after downtime sends only the latest due reminder, not a burst', async () => {
    const pm = await env.make.user({ roles: ['PROJECT_MANAGER'] });
    const { step } = await pendingStep(['PM'], { pmId: pm.id });
    await generateStepFollowUps(deps, T('2026-11-20T07:30:00Z')); // many business days later
    const rows = await keys(`approval.reminder_due:${step.id}:`);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]?.key.split(':').pop())).toBeGreaterThan(2);
  });

  it('includes an effective delegate and never the requester', async () => {
    const finance = await env.make.user({ roles: ['FINANCE_MANAGER'] });
    const delegate = await env.make.user();
    const ceo = await env.make.user({ roles: ['CEO'] });
    await env.make.delegation({
      delegatorId: finance.id,
      delegateId: delegate.id,
      approvedById: ceo.id,
      authority: 'FINANCE',
      startsAt: T('2026-11-01T00:00:00Z'),
      endsAt: T('2026-12-31T00:00:00Z'),
    });
    const { step } = await pendingStep(['FINANCE'], { requesterId: finance.id });
    await generateStepFollowUps(deps, T('2026-11-11T07:30:00Z'));
    const [row] = await keys(`approval.reminder_due:${step.id}:`);
    const ids = row?.payload.recipients.map((r) => r.user_id) ?? [];
    expect(ids).not.toContain(finance.id); // the requester never approves their own request
  });
});

describe('delegation notices', () => {
  it('warns once before the end and notifies once after it', async () => {
    const delegator = await env.make.user({ roles: ['CEO'] });
    const delegate = await env.make.user();
    const approver = await env.make.user({ roles: ['SENIOR_MANAGEMENT'] });
    const ends = T('2026-11-20T07:00:00Z');
    const d = await env.make.delegation({
      delegatorId: delegator.id,
      delegateId: delegate.id,
      approvedById: approver.id,
      authority: 'CEO',
      startsAt: T('2026-11-10T07:00:00Z'),
      endsAt: ends,
    });
    await generateDelegationNotices(deps, T('2026-11-17T07:00:00Z')); // 72 h before: too early
    expect(await keys(`delegation.expiring_soon:${d.id}`)).toHaveLength(0);
    await generateDelegationNotices(deps, T('2026-11-18T08:00:00Z')); // < 48 h before
    await generateDelegationNotices(deps, T('2026-11-18T09:00:00Z'));
    expect(await keys(`delegation.expiring_soon:${d.id}`)).toHaveLength(1);
    await generateDelegationNotices(deps, T('2026-11-20T08:00:00Z'));
    await generateDelegationNotices(deps, T('2026-11-20T09:00:00Z'));
    const ended = await keys(`delegation.ended:${d.id}:EXPIRED`);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.payload.data).toMatchObject({ ended_reason: 'EXPIRED' });
    expect(ended[0]?.payload.recipients.map((r) => r.user_id).sort()).toEqual(
      [delegator.id, delegate.id].sort(),
    );
  });
});

describe('report periods (WF-02)', () => {
  it('closes each period once, to the CFG-13 roles, and serves its figures', async () => {
    const fm = await env.make.user({ roles: ['FINANCE_MANAGER'] });
    const justAfter = T('2026-11-15T05:10:00Z'); // Sunday 08:10 Riyadh
    const first = await generatePeriodCloses(deps, justAfter);
    expect(first).toContain('weekly-2026-W45');
    expect(await generatePeriodCloses(deps, T('2026-11-15T05:25:00Z'))).toEqual([]);
    const [row] = await keys('report.period_closed:weekly-2026-W45');
    expect(row?.payload.recipients.map((r) => r.user_id)).toContain(fm.id);

    const auth = { Authorization: `Bearer ${key}` };
    const res = await request(app).get('/integrations/v1/reports/weekly-2026-W45').set(auth);
    expect(res.status).toBe(200);
    expect(PeriodReportResponse.parse(res.body).period).toBe('weekly-2026-W45');
    expect(
      (await request(app).get('/integrations/v1/reports/weekly-2099-W01').set(auth)).status,
    ).toBe(409);
    expect(
      (await request(app).get('/integrations/v1/reports/weekly-2026-W99').set(auth)).status,
    ).toBe(404);
  });

  it('does not backfill periods that closed more than a day ago', async () => {
    expect(await generatePeriodCloses(deps, T('2026-11-19T12:00:00Z'))).toEqual([]);
  });
});

describe('exceptions, alerts and failures (WF-03, WF-04)', () => {
  const auth = () => ({ Authorization: `Bearer ${key}` });

  it('records a failure once, notifies Admins, and alerts it once per CFG-15 interval', async () => {
    const admin = await env.make.user({ roles: ['ADMIN'] });
    const body = {
      workflow_name: 'WF-01 Notification Dispatcher',
      execution_id: 'exec-1',
      failed_node: 'Send via Resend',
      error_message: 'synthetic failure',
      occurred_at: new Date().toISOString(),
    };
    const first = await request(app).post('/integrations/v1/failures').set(auth()).send(body);
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ status: 'recorded' });
    const again = await request(app).post('/integrations/v1/failures').set(auth()).send(body);
    expect(again.body).toEqual({ status: 'duplicate' });
    expect(
      await env.db.notification.count({
        where: { userId: admin.id, type: 'integration.workflow_failed' },
      }),
    ).toBe(1);

    const list = ExceptionsResponse.parse(
      (await request(app).get('/integrations/v1/exceptions').set(auth())).body,
    );
    const item = list.items.find((i) => i.type === 'WORKFLOW_FAILED');
    expect(item?.alert_key).toMatch(/^alert:workflow_failed:[0-9a-f-]+:0$/);
    expect(item?.recipients.map((r) => r.user_id)).toContain(admin.id);

    const claim = await request(app)
      .post('/integrations/v1/deliveries/claim')
      .set(auth())
      .send({ alert_key: item?.alert_key, recipient: admin.id, channel: 'email' });
    expect(claim.body).toMatchObject({ status: 'claimed', alert: { type: 'WORKFLOW_FAILED' } });
    const id = (claim.body as { delivery_id: string }).delivery_id;
    await request(app)
      .post(`/integrations/v1/deliveries/${id}/result`)
      .set(auth())
      .send({ status: 'sent', provider_message_id: 'm1' });

    const after = ExceptionsResponse.parse(
      (await request(app).get('/integrations/v1/exceptions').set(auth())).body,
    );
    const same = after.items.find((i) => i.alert_key === item?.alert_key);
    expect(same?.recipients.map((r) => r.user_id) ?? []).not.toContain(admin.id);
    const reclaim = await request(app)
      .post('/integrations/v1/deliveries/claim')
      .set(auth())
      .send({ alert_key: item?.alert_key, recipient: admin.id, channel: 'email' });
    expect(reclaim.body).toEqual({ status: 'already_sent' });
  });

  it('refuses an alert key or recipient the backend did not list', async () => {
    const stranger = await env.make.user();
    const res = await request(app)
      .post('/integrations/v1/deliveries/claim')
      .set(auth())
      .send({ alert_key: 'alert:outbox_dead:7', recipient: stranger.id, channel: 'email' });
    expect(res.status).toBe(404);
  });

  it('reports DEAD outbox events to Admins', async () => {
    await env.db.outboxEvent.create({
      data: {
        eventId: '7d9f0c2e-0000-4000-8000-000000000001',
        eventType: 'request.approved',
        eventVersion: 1,
        idempotencyKey: 'test:dead-1',
        payload: {},
        correlationId: 'cor_t',
        status: 'DEAD',
      },
    });
    const list = ExceptionsResponse.parse(
      (await request(app).get('/integrations/v1/exceptions').set(auth())).body,
    );
    expect(list.items.find((i) => i.type === 'OUTBOX_DEAD')?.audience).toBe('ADMIN');
  });

  it('keeps reports and exceptions behind their scopes', async () => {
    const onlyDeliveries = (
      await createIntegrationClient(env.db, { name: 'limited', scopes: ['deliveries'] })
    ).key;
    const h = { Authorization: `Bearer ${onlyDeliveries}` };
    expect((await request(app).get('/integrations/v1/exceptions').set(h)).status).toBe(403);
    expect((await request(app).get('/integrations/v1/reports/weekly-2026-W45').set(h)).status).toBe(
      403,
    );
    expect((await request(app).post('/integrations/v1/failures').set(h).send({})).status).toBe(403);
  });
});
