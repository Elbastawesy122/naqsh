// AG1–AG4 integration tests (throwaway database; no provider is called — n8n's side is simulated,
// WF-07 by a local HTTP server). Approved: Anthropic claude-haiku-5-5 (EX-13), USD 5/month (EX-18).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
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
import { createAuthModule, createMemoryMailer } from '../../auth/index.js';
import { buildIntegrationApi, buildModuleRoutes } from '../../index.js';
import { createIntegrationClient } from '../../notifications/index.js';
import { costOf } from '../index.js';

let env: CoreTestEnv;
let app: Express;
let key: string;
let storageDir: string;
let wf07: Server;
let wf07Calls: { headers: Record<string, unknown>; body: string }[] = [];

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
const bearer = () => ({ Authorization: `Bearer ${key}` });

beforeAll(async () => {
  env = await setupCoreDatabase();
  storageDir = await mkdtemp(join(tmpdir(), 'naqsh-ag-'));
  wf07 = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      wf07Calls.push({ headers: req.headers, body });
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          answer: 'طلبك بانتظار مدير المشروع.',
          input_tokens: 2000,
          output_tokens: 100,
        }),
      );
    });
  });
  await new Promise<void>((r) => wf07.listen(0, '127.0.0.1', r));
  const port = (wf07.address() as AddressInfo).port;
  const core = env.deps({
    config: {
      AI_CAPABILITIES_RELEASED: true,
      AI_GLOBAL_MONTHLY_CAP_USD: '5',
      STORAGE_DIR: storageDir,
      N8N_ASSISTANT_WEBHOOK_URL: `http://127.0.0.1:${String(port)}/webhook/naqsh-assistant`,
      N8N_WEBHOOK_SECRET: 's'.repeat(40),
      N8N_WEBHOOK_TOKEN: 't'.repeat(40),
    },
  });
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, {
    routes: buildModuleRoutes(core, auth.routes, { storage: createFilesystemStorage(storageDir) }),
    integrationRouter: buildIntegrationApi(core),
  });
  key = (
    await createIntegrationClient(env.db, { name: 'n8n-ai', scopes: ['ai:runs', 'ai:suggestions'] })
  ).key;
  const admin = await person(['ADMIN']);
  for (const capability of ['DOC', 'REVIEW', 'ASSIST', 'INSIGHT']) {
    const r = await request(app)
      .patch(`/api/ai/settings/${capability}`)
      .set(admin.headers)
      .send({
        enabled: true,
        dailyRunCap: 50,
        monthlyRunCap: 500,
        monthlyCostCapUsd: '2',
        reason: 'EX-13/EX-18 approved',
      });
    expect(r.status).toBe(200);
  }
});

afterAll(async () => {
  wf07.close();
  await env.teardown();
  await rm(storageDir, { recursive: true, force: true });
});

it('prices runs from tokens (Haiku 5.5: $0.10 / $0.50 per MTok), rounded up', () => {
  expect(costOf('claude-haiku-5-5', 1_000_000, 0)).toBe(1_000n); // $0.1000
  expect(costOf('claude-haiku-5-5', 0, 1_000_000)).toBe(5_000n); // $0.5000
  expect(costOf('claude-haiku-5-5', 900, 120)).toBe(2n); // 0.00015 → $0.0002
});

it('refuses a model that is not approved', async () => {
  const r = await request(app)
    .post('/integrations/v1/ai/runs')
    .set(bearer())
    .send({ capability: 'DOC', workflow: 'x', prompt_version: 'v1', model: 'some-other-model' });
  expect(r.status).toBe(422);
});

describe('AG-DOC and AG-REVIEW on a real request', () => {
  it('lists a quotation, serves its content, stores the extraction; requester sees it, review notes hidden from the requester', async () => {
    const pm = await person(['PROJECT_MANAGER']);
    const requester = await person(['REQUESTER']);
    const fm = await person(['FINANCE_MANAGER']);
    const admin = await env.make.user({ roles: ['ADMIN'] });
    const project = await env.make.project({ primaryPmId: pm.id, memberIds: [requester.id] });
    const supplier = await env.make.supplier({ createdById: admin.id });
    const pr = await env.make.purchaseRequest({
      requesterId: requester.id,
      projectId: project.id,
      departmentId: (await env.make.department()).id,
      supplierId: supplier.id,
    });
    await env.db.purchaseRequest.update({ where: { id: pr.id }, data: { budgetExceeded: false } });
    // A real stored QUOTATION (PNG) and a SUPPORTING file that must never be served.
    const storage = createFilesystemStorage(storageDir);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    await storage.put('attachments/ag-quote', png, 'image/png');
    await storage.put('attachments/ag-support', png, 'image/png');
    const quote = await env.db.attachment.create({
      data: {
        requestId: pr.id,
        category: 'QUOTATION',
        originalName: 'q.png',
        storageKey: 'attachments/ag-quote',
        detectedMime: 'image/png',
        sizeBytes: png.length,
        sha256: 'a'.repeat(64),
        validationStatus: 'ACCEPTED',
        uploadedById: requester.id,
      },
    });
    const supporting = await env.db.attachment.create({
      data: {
        requestId: pr.id,
        category: 'SUPPORTING',
        originalName: 's.png',
        storageKey: 'attachments/ag-support',
        detectedMime: 'image/png',
        sizeBytes: png.length,
        sha256: 'b'.repeat(64),
        validationStatus: 'ACCEPTED',
        uploadedById: requester.id,
      },
    });
    const work = await request(app).get('/integrations/v1/ai/work/doc').set(bearer());
    expect(
      (work.body as { items: { attachment_id: string }[] }).items.map((i) => i.attachment_id),
    ).toContain(quote.id);
    expect(
      (
        await request(app)
          .get(`/integrations/v1/ai/attachments/${supporting.id}/content`)
          .set(bearer())
      ).status,
    ).toBe(404);
    const content = await request(app)
      .get(`/integrations/v1/ai/attachments/${quote.id}/content`)
      .set(bearer());
    expect(content.body).toMatchObject({
      media_type: 'image/png',
      data_base64: png.toString('base64'),
    });

    const run = await request(app)
      .post('/integrations/v1/ai/runs')
      .set(bearer())
      .send({
        capability: 'DOC',
        workflow: 'wf-05',
        prompt_version: 'doc-1',
        model: 'claude-haiku-5-5',
        correlation_id: quote.id,
      });
    const runId = (run.body as { run_id: string }).run_id;
    const stored = await request(app)
      .post('/integrations/v1/ai/suggestions')
      .set(bearer())
      .send({
        run_id: runId,
        subject_type: 'attachment',
        subject_id: quote.id,
        payload: {
          supplier_name: { value: 'مؤسسة', confidence: 0.9 },
          vat_number: { value: null, confidence: 0 },
          quote_number: { value: 'Q1', confidence: 0.9 },
          quote_date: { value: null, confidence: 0 },
          valid_until: { value: null, confidence: 0 },
          total_amount: { value: '100.00', confidence: 0.8 },
          vat_amount: { value: null, confidence: 0 },
          items: [],
          missing_fields: ['vat_number'],
        },
      });
    expect(stored.status).toBe(201);
    await request(app)
      .post(`/integrations/v1/ai/runs/${runId}/result`)
      .set(bearer())
      .send({ status: 'SUCCEEDED', duration_ms: 900, input_tokens: 1500, output_tokens: 200 });
    // Not offered again once extracted.
    const again = await request(app).get('/integrations/v1/ai/work/doc').set(bearer());
    expect(
      (again.body as { items: { attachment_id: string }[] }).items.map((i) => i.attachment_id),
    ).not.toContain(quote.id);
    // Requester notified and can see the extraction.
    expect(
      await env.db.notification.count({
        where: { userId: requester.id, type: 'ai.suggestion.ready' },
      }),
    ).toBe(1);
    const mine = await request(app)
      .get(`/api/ai/suggestions?subjectType=purchase_request&subjectId=${pr.requestNo}`)
      .set(requester.headers);
    expect(
      (mine.body as { items: { capability: string }[] }).items.map((i) => i.capability),
    ).toEqual(['DOC']);

    // AG-REVIEW: a pending cycle; FM sees the notes, the requester does not.
    const cycle = await env.make.approvalCycle({ requestId: pr.id, chain: ['PM'] });
    await env.db.approvalCycle.update({
      where: { id: cycle.id },
      data: {
        requestSnapshot: {
          requestNo: pr.requestNo,
          attachments: [{ id: quote.id, category: 'QUOTATION' }],
        },
      },
    });
    await env.db.purchaseRequest.update({
      where: { id: pr.id },
      data: { status: 'PENDING_APPROVAL' },
    });
    const reviewWork = await request(app).get('/integrations/v1/ai/work/review').set(bearer());
    const item = (
      reviewWork.body as {
        items: { request_no: string; context: { quotation_extractions: unknown[] } }[];
      }
    ).items.find((i) => i.request_no === pr.requestNo);
    expect(item?.context.quotation_extractions).toHaveLength(1);
    const rrun = await request(app)
      .post('/integrations/v1/ai/runs')
      .set(bearer())
      .send({
        capability: 'REVIEW',
        workflow: 'wf-06',
        prompt_version: 'review-1',
        model: 'claude-haiku-5-5',
      });
    expect(
      (
        await request(app)
          .post('/integrations/v1/ai/suggestions')
          .set(bearer())
          .send({
            run_id: (rrun.body as { run_id: string }).run_id,
            subject_type: 'purchase_request',
            subject_id: pr.requestNo,
            payload: {
              summary: 'لا تعارض ظاهر.',
              notes: [
                { kind: 'PRICE', severity: 'INFO', text: 'السعر متسق مع العرض.', reference: 'Q1' },
              ],
            },
          })
      ).status,
    ).toBe(201);
    const forFm = await request(app)
      .get(`/api/ai/suggestions?subjectType=purchase_request&subjectId=${pr.requestNo}`)
      .set(fm.headers);
    expect(
      (forFm.body as { items: { capability: string }[] }).items.map((i) => i.capability),
    ).toContain('REVIEW');
    const forReq = await request(app)
      .get(`/api/ai/suggestions?subjectType=purchase_request&subjectId=${pr.requestNo}`)
      .set(requester.headers);
    expect(
      (forReq.body as { items: { capability: string }[] }).items.map((i) => i.capability),
    ).not.toContain('REVIEW');
    // An outsider sees nothing (404: the request is not readable).
    const outsider = await person(['REQUESTER']);
    expect(
      (
        await request(app)
          .get(`/api/ai/suggestions?subjectType=purchase_request&subjectId=${pr.requestNo}`)
          .set(outsider.headers)
      ).status,
    ).toBe(404);
    // A decision records, never applies: the request is unchanged.
    const reviewId = (forFm.body as { items: { id: string; capability: string }[] }).items.find(
      (i) => i.capability === 'REVIEW',
    )?.id;
    expect(
      (
        await request(app)
          .post(`/api/ai/suggestions/${reviewId ?? ''}/decision`)
          .set(fm.headers)
          .send({ decision: 'ACCEPTED' })
      ).status,
    ).toBe(200);
    expect((await env.db.purchaseRequest.findUniqueOrThrow({ where: { id: pr.id } })).status).toBe(
      'PENDING_APPROVAL',
    );
  });
});

describe('AG-ASSIST through WF-07 (simulated)', () => {
  it('answers the asker with context from their own readable requests; stores only the run numbers', async () => {
    const requester = await person(['REQUESTER']);
    wf07Calls = [];
    const r = await request(app)
      .post('/api/ai/assistant/ask')
      .set(requester.headers)
      .send({ question: 'ما حالة طلبي؟' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ answer: 'طلبك بانتظار مدير المشروع.' });
    expect(wf07Calls).toHaveLength(1);
    expect(String(wf07Calls[0]?.headers['x-naqsh-signature'])).toMatch(/^sha256=[0-9a-f]{64}$/);
    const runRow = await env.db.aiRun.findUniqueOrThrow({
      where: { id: (r.body as { runId: string }).runId },
    });
    expect(runRow).toMatchObject({
      capability: 'ASSIST',
      status: 'SUCCEEDED',
      requestedById: requester.id,
      inputTokens: 2000,
    });
    expect(runRow.costUsd?.toFixed(4)).toBe('0.0003'); // 2000×0.10 + 100×0.50 per MTok, rounded up
  });
});

describe('EX-18 global cap', () => {
  it('stops every capability once this month reaches the global cap', async () => {
    await env.admin.query(
      `INSERT INTO ai_runs (capability, workflow, prompt_version, model, status, cost_usd, started_at, finished_at)
       VALUES ('INSIGHT', 'seed', 'v', 'claude-haiku-5-5', 'SUCCEEDED', 5, now(), now())`,
    );
    const status = await request(app).get('/integrations/v1/ai/capabilities/DOC').set(bearer());
    expect(status.body).toMatchObject({
      available: false,
      reason: expect.stringMatching(/COST_CAP_REACHED/),
    });
    const work = await request(app).get('/integrations/v1/ai/work/doc').set(bearer());
    expect(work.body).toEqual({ items: [] });
    const requester = await person(['REQUESTER']);
    expect(
      (
        await request(app)
          .post('/api/ai/assistant/ask')
          .set(requester.headers)
          .send({ question: 'سؤال؟' })
      ).status,
    ).toBe(403);
  });
});
