// AI1 integration tests on a throwaway database (§23.6 AI1 acceptance):
//  - no integration endpoint changes business data (only ai_runs / ai_suggestions are written);
//  - output that doesn't match the schema is not stored;
//  - a disabled capability answers 403;
//  - reaching a cap stops the capability;
//  - no document text in the records.
// Two apps share the database: release gate off (production today) and on (after I5).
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
import { buildIntegrationApi, buildModuleRoutes } from '../../index.js';
import { createIntegrationClient } from '../../notifications/index.js';
import { verifyAssistantToken } from '../index.js';

let env: CoreTestEnv;
let gated: Express;
let released: Express;
let runsKey: string;
let suggestionsKey: string;
let otherKey: string;

const build = (release: boolean) => {
  const core = env.deps({ config: { AI_CAPABILITIES_RELEASED: release } });
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  return createApp(core, {
    routes: buildModuleRoutes(core, auth.routes),
    integrationRouter: buildIntegrationApi(core),
  });
};

const sessionFor = async (roles: Role[], reauth = true) => {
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
const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

const validDoc = {
  supplier_name: { value: 'مؤسسة تجريبية', confidence: 0.9 },
  vat_number: { value: '300000000000003', confidence: 0.8 },
  quote_number: { value: 'Q-1', confidence: 0.95 },
  quote_date: { value: '2026-11-01', confidence: 0.9 },
  valid_until: { value: null, confidence: 0 },
  total_amount: { value: '1150.00', confidence: 0.9 },
  vat_amount: { value: '150.00', confidence: 0.9 },
  items: [{ description: 'بند', quantity: '1', unit_price: '1000.00', confidence: 0.7 }],
  missing_fields: ['valid_until'],
};
const startBody = {
  capability: 'DOC',
  workflow: 'ai-reference',
  prompt_version: 'doc-1',
  model: 'claude-haiku-5-5',
};

const enableDoc = async (caps: { daily: number; monthly: number; cost: string }) => {
  const admin = await sessionFor(['ADMIN']);
  const r = await request(released).patch('/api/ai/settings/DOC').set(admin.headers).send({
    enabled: true,
    dailyRunCap: caps.daily,
    monthlyRunCap: caps.monthly,
    monthlyCostCapUsd: caps.cost,
    reason: 'اختبار',
  });
  expect(r.status).toBe(200);
};

beforeAll(async () => {
  env = await setupCoreDatabase();
  gated = build(false);
  released = build(true);
  runsKey = (await createIntegrationClient(env.db, { name: 'ai-runs', scopes: ['ai:runs'] })).key;
  suggestionsKey = (
    await createIntegrationClient(env.db, {
      name: 'ai-sugg',
      scopes: ['ai:runs', 'ai:suggestions'],
    })
  ).key;
  otherKey = (await createIntegrationClient(env.db, { name: 'mail', scopes: ['deliveries'] })).key;
});

afterAll(async () => {
  await env.teardown();
});

describe('defaults and the release gate (CFG-14, I5)', () => {
  it('seeds every capability disabled, with zero caps and no cost cap', async () => {
    const admin = await sessionFor(['ADMIN'], false);
    const r = await request(gated).get('/api/ai/settings').set(admin.headers);
    expect(r.status).toBe(200);
    const body = r.body as {
      released: boolean;
      items: {
        capability: string;
        enabled: boolean;
        monthlyCostCapUsd: null;
        unavailableReason: string;
      }[];
    };
    expect(body.released).toBe(false);
    expect(body.items.map((i) => i.capability)).toEqual(['DOC', 'REVIEW', 'ASSIST', 'INSIGHT']);
    for (const item of body.items) {
      expect(item).toMatchObject({
        enabled: false,
        monthlyCostCapUsd: null,
        unavailableReason: 'NOT_RELEASED',
      });
    }
  });

  it('only Admin reads or changes the switches', async () => {
    for (const role of ['FINANCE_MANAGER', 'SENIOR_MANAGEMENT', 'AUDITOR', 'REQUESTER'] as const) {
      const s = await sessionFor([role]);
      expect((await request(gated).get('/api/ai/settings').set(s.headers)).status).toBe(403);
      const patch = await request(gated)
        .patch('/api/ai/settings/DOC')
        .set(s.headers)
        .send({ dailyRunCap: 1, reason: 'x' });
      expect(patch.status).toBe(403);
    }
  });

  it('a change needs a fresh step-up', async () => {
    const admin = await sessionFor(['ADMIN'], false);
    const r = await request(gated)
      .patch('/api/ai/settings/DOC')
      .set(admin.headers)
      .send({ dailyRunCap: 1, reason: 'x' });
    expect(r.status).toBe(401);
    expect((r.body as { error: { code: string } }).error.code).toBe('REAUTH_REQUIRED');
  });

  it('refuses enabling before the release gate, but allows preparing caps (audited)', async () => {
    const admin = await sessionFor(['ADMIN']);
    const enable = await request(gated)
      .patch('/api/ai/settings/REVIEW')
      .set(admin.headers)
      .send({ enabled: true, monthlyCostCapUsd: '5', reason: 'تجربة' });
    expect(enable.status).toBe(422);
    const caps = await request(gated)
      .patch('/api/ai/settings/REVIEW')
      .set(admin.headers)
      .send({ dailyRunCap: 3, monthlyRunCap: 30, monthlyCostCapUsd: '5', reason: 'تجهيز السقوف' });
    expect(caps.status).toBe(200);
    expect(caps.body).toMatchObject({ enabled: false, dailyRunCap: 3, monthlyCostCapUsd: '5' });
    const audit = await env.db.auditLog.findFirst({
      where: { action: 'ai.setting_changed' },
      orderBy: { seq: 'desc' },
    });
    expect(audit?.changes).toMatchObject({ capability: 'REVIEW', reason: 'تجهيز السقوف' });
  });

  it('refuses enabling without a monthly cost cap even when released (EX-18)', async () => {
    const admin = await sessionFor(['ADMIN']);
    const r = await request(released)
      .patch('/api/ai/settings/INSIGHT')
      .set(admin.headers)
      .send({ enabled: true, reason: 'x' });
    expect(r.status).toBe(422);
  });

  it('a disabled capability answers 403 to n8n and stores nothing', async () => {
    const before = await env.db.aiRun.count();
    const r = await request(gated)
      .post('/integrations/v1/ai/runs')
      .set(bearer(runsKey))
      .send(startBody);
    expect(r.status).toBe(403);
    const status = await request(gated)
      .get('/integrations/v1/ai/capabilities/DOC')
      .set(bearer(runsKey));
    expect(status.body).toEqual({ capability: 'DOC', available: false, reason: 'NOT_RELEASED' });
    const off = await request(released)
      .post('/integrations/v1/ai/runs')
      .set(bearer(runsKey))
      .send(startBody);
    expect(off.status).toBe(403);
    expect(await env.db.aiRun.count()).toBe(before);
  });

  it('the assistant token is refused while ASSIST is unavailable', async () => {
    const user = await sessionFor(['REQUESTER']);
    const r = await request(gated).post('/api/ai/assistant/token').set(user.headers);
    expect(r.status).toBe(403);
  });

  it('integration scopes apply: a mail key cannot record AI runs', async () => {
    const r = await request(released)
      .post('/integrations/v1/ai/runs')
      .set(bearer(otherKey))
      .send(startBody);
    expect(r.status).toBe(403);
  });
});

describe('runs, suggestions and caps (released, DOC enabled)', () => {
  beforeAll(async () => {
    await enableDoc({ daily: 3, monthly: 100, cost: '1' });
  });

  it('reserves a run, records its numbers, and stores a schema-valid suggestion', async () => {
    const start = await request(released)
      .post('/integrations/v1/ai/runs')
      .set(bearer(suggestionsKey))
      .send({ ...startBody, correlation_id: 'c-1' });
    expect(start.status).toBe(201);
    const runId = (start.body as { run_id: string }).run_id;
    const suggestion = await request(released)
      .post('/integrations/v1/ai/suggestions')
      .set(bearer(suggestionsKey))
      .send({ run_id: runId, subject_type: 'attachment', subject_id: 'att-1', payload: validDoc });
    expect(suggestion.status).toBe(201);
    expect(suggestion.body).toMatchObject({ status: 'PENDING_REVIEW' });
    const finish = await request(released)
      .post(`/integrations/v1/ai/runs/${runId}/result`)
      .set(bearer(runsKey))
      .send({
        status: 'SUCCEEDED',
        duration_ms: 1200,
        input_tokens: 900,
        output_tokens: 120,
        cost_usd: '0.0040',
      });
    expect(finish.status).toBe(204);
    const again = await request(released)
      .post(`/integrations/v1/ai/runs/${runId}/result`)
      .set(bearer(runsKey))
      .send({ status: 'FAILED', duration_ms: 1 });
    expect(again.status).toBe(409);
    const run = await env.db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: 'SUCCEEDED', promptVersion: 'doc-1', inputTokens: 900 });
    expect(run.costUsd?.toFixed(4)).toBe('0.0040');
  });

  it('output that does not match the schema is not stored, and the run is marked rejected', async () => {
    const start = await request(released)
      .post('/integrations/v1/ai/runs')
      .set(bearer(runsKey))
      .send(startBody);
    const runId = (start.body as { run_id: string }).run_id;
    const secretText = 'نص مستند سري يجب ألا يُحفظ';
    const before = await env.db.aiSuggestion.count();
    const bad = await request(released)
      .post('/integrations/v1/ai/suggestions')
      .set(bearer(suggestionsKey))
      .send({
        run_id: runId,
        subject_type: 'attachment',
        subject_id: 'att-2',
        payload: { ...validDoc, vat_number: { value: secretText, confidence: 0.5 } },
      });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain(secretText);
    expect(await env.db.aiSuggestion.count()).toBe(before);
    expect((await env.db.aiRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe(
      'OUTPUT_REJECTED',
    );
  });

  it('a capability without an output schema stores nothing', async () => {
    const admin = await sessionFor(['ADMIN']);
    await request(released).patch('/api/ai/settings/INSIGHT').set(admin.headers).send({
      enabled: true,
      dailyRunCap: 5,
      monthlyRunCap: 5,
      monthlyCostCapUsd: '1',
      reason: 'x',
    });
    const start = await request(released)
      .post('/integrations/v1/ai/runs')
      .set(bearer(runsKey))
      .send({ ...startBody, capability: 'INSIGHT' });
    expect(start.status).toBe(201);
    const r = await request(released)
      .post('/integrations/v1/ai/suggestions')
      .set(bearer(suggestionsKey))
      .send({
        run_id: (start.body as { run_id: string }).run_id,
        subject_type: 'report',
        subject_id: 'r',
        payload: {},
      });
    expect(r.status).toBe(400);
  });

  it('reaching the daily run cap stops the capability (403), counted on reserved runs', async () => {
    // Two DOC runs so far today; the cap is 3.
    expect(
      (
        await request(released)
          .post('/integrations/v1/ai/runs')
          .set(bearer(runsKey))
          .send(startBody)
      ).status,
    ).toBe(201);
    const capped = await request(released)
      .post('/integrations/v1/ai/runs')
      .set(bearer(runsKey))
      .send(startBody);
    expect(capped.status).toBe(403);
    expect(JSON.stringify(capped.body)).toContain('DAILY_RUN_CAP_REACHED');
    const status = await request(released)
      .get('/integrations/v1/ai/capabilities/DOC')
      .set(bearer(runsKey));
    expect(status.body).toMatchObject({ available: false, reason: 'DAILY_RUN_CAP_REACHED' });
  });

  it('reaching the monthly cost cap stops the capability', async () => {
    await enableDoc({ daily: 100, monthly: 100, cost: '0.0040' });
    const status = await request(released)
      .get('/integrations/v1/ai/capabilities/DOC')
      .set(bearer(runsKey));
    expect(status.body).toMatchObject({ available: false, reason: 'MONTHLY_COST_CAP_REACHED' });
  });

  it('the AI endpoints never touched business tables', async () => {
    expect(await env.db.purchaseRequest.count()).toBe(0);
    expect(await env.db.attachment.count()).toBe(0);
    expect(await env.db.outboxEvent.count()).toBe(0);
  });

  it('ai_runs holds no text columns for documents, prompts or output', async () => {
    const { rows } = await env.admin.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'ai_runs' ORDER BY 1",
    );
    expect(rows.map((r) => r.column_name)).toEqual(
      [
        'capability',
        'correlation_id',
        'cost_usd',
        'duration_ms',
        'error_code',
        'finished_at',
        'id',
        'input_tokens',
        'model',
        'output_tokens',
        'prompt_version',
        'requested_by',
        'started_at',
        'status',
        'workflow',
      ].sort(),
    );
  });
});

describe('assistant token (released, ASSIST enabled)', () => {
  it('issues a 5-minute read-only token bound to the user', async () => {
    const admin = await sessionFor(['ADMIN']);
    const enable = await request(released)
      .patch('/api/ai/settings/ASSIST')
      .set(admin.headers)
      .send({
        enabled: true,
        dailyRunCap: 10,
        monthlyRunCap: 10,
        monthlyCostCapUsd: '1',
        reason: 'x',
      });
    expect(enable.status).toBe(200);
    const user = await sessionFor(['REQUESTER'], false);
    const r = await request(released).post('/api/ai/assistant/token').set(user.headers);
    expect(r.status).toBe(201);
    const { token, expiresAt } = r.body as { token: string; expiresAt: string };
    expect(new Date(expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    expect(await verifyAssistantToken(env.db, token, new Date())).toEqual({
      userId: user.id,
      readOnly: true,
    });
    expect(await verifyAssistantToken(env.db, token, new Date(Date.now() + 6 * 60_000))).toBeNull();
    expect(await verifyAssistantToken(env.db, `${token}x`, new Date())).toBeNull();
  });
});
