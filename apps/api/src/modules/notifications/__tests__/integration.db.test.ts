// N1 integration tests. Acceptance (§23.7 N1): an event reaches the webhook signed; n8n down loses
// no event; no duplicate delivery; a wrong key is refused; the n8n key is refused on business
// routes; DEAD produces an in-app Admin notice without n8n. The webhook is a real local HTTP server
// that verifies the HMAC exactly as the spec describes (§12.6).
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { WEBHOOK_SIGNATURE, WEBHOOK_TOKEN_HEADER } from '@naqsh/contracts';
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
import { createLogger } from '../../../core/logger.js';
import { enqueueEvent, withTransaction } from '../../../core/index.js';
import { createTestSession } from '../../../core/testing/test-sessions.js';
import { createAuthModule, createMemoryMailer } from '../../auth/index.js';
import { buildIntegrationApi, buildModuleRoutes } from '../../index.js';
import { createIntegrationClient, dispatchDueEvents, type WebhookTarget } from '../index.js';

const SECRET = randomBytes(32).toString('hex'); // generated per run, never a literal
const TOKEN = randomBytes(32).toString('hex');
const logger = createLogger('silent');

let env: CoreTestEnv;
let app: Express;
let server: Server;
let target: WebhookTarget;
let received: { headers: IncomingMessage['headers']; body: string; validSignature: boolean }[] = [];
let webhookStatus = 200;
let recipientId: string;
let adminId: string;
let n8nKey: string;
let readOnlyKey: string;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      data += chunk;
    });
    req.on('end', () => {
      resolve(data);
    });
  });

const enqueue = (key: string, extra: { expiresAt?: Date; occurredAt?: Date } = {}) =>
  withTransaction(env.db, (tx) =>
    enqueueEvent(tx, {
      type: 'request.approved',
      data: { request_no: 'PR-2026-00042', title: 'طلب اختبار' },
      recipients: [
        {
          user_id: recipientId,
          name: 'مستلم',
          email: 'delivered@resend.dev',
          role_in_event: 'requester',
        },
      ],
      idempotencyKey: key,
      correlationId: 'cor_test',
      links: { primary: `${APP_ORIGIN}/requests/PR-2026-00042` },
      ...extra,
    }),
  );

const run = (now = () => new Date()) =>
  dispatchDueEvents({
    db: env.db,
    logger,
    target,
    fetch: (url, init) => fetch(url, init),
    now,
  });

const integration = (key: string | undefined) => {
  const auth = key ? { Authorization: `Bearer ${key}` } : {};
  return {
    claim: (body: object) =>
      request(app).post('/integrations/v1/deliveries/claim').set(auth).send(body),
    result: (id: string, body: object) =>
      request(app).post(`/integrations/v1/deliveries/${id}/result`).set(auth).send(body),
  };
};

beforeAll(async () => {
  env = await setupCoreDatabase();
  const core = env.deps({ logger });
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, {
    routes: buildModuleRoutes(core, auth.routes),
    integrationRouter: buildIntegrationApi(core),
  });
  recipientId = (await env.make.user()).id;
  adminId = (await env.make.user({ roles: ['ADMIN'] })).id;
  n8nKey = (await createIntegrationClient(env.db, { name: 'n8n', scopes: ['deliveries'] })).key;
  readOnlyKey = (
    await createIntegrationClient(env.db, { name: 'reports-only', scopes: ['reports:read'] })
  ).key;

  server = createServer((req, res) => {
    void readBody(req).then((body) => {
      const ts = String(req.headers[WEBHOOK_SIGNATURE.timestampHeader]);
      const expected = `sha256=${createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex')}`;
      received.push({
        headers: req.headers,
        body,
        validSignature: req.headers[WEBHOOK_SIGNATURE.signatureHeader] === expected,
      });
      res.statusCode = webhookStatus;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  target = {
    url: `http://127.0.0.1:${String(port)}/webhook/naqsh-wf01`,
    secret: SECRET,
    token: TOKEN,
  };
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await env.teardown();
});

beforeEach(async () => {
  received = [];
  webhookStatus = 200;
  await env.db.outboxEvent.updateMany({
    where: { status: { in: ['PENDING', 'RETRYING'] } },
    data: { status: 'EXPIRED' },
  });
});

describe('outbox sender', () => {
  it('dispatches a due event once, signed, with the stored envelope as body', async () => {
    const { eventId } = await enqueue('t:dispatch');
    expect(await run()).toMatchObject({ dispatched: 1, retrying: 0 });
    expect(received).toHaveLength(1);
    const [hit] = received;
    expect(hit?.validSignature).toBe(true);
    expect(hit?.headers[WEBHOOK_SIGNATURE.eventIdHeader]).toBe(eventId);
    expect(hit?.headers[WEBHOOK_TOKEN_HEADER]).toBe(TOKEN);
    expect(JSON.parse(hit?.body ?? '{}')).toMatchObject({
      event_id: eventId,
      event_type: 'request.approved',
    });
    const row = await env.db.outboxEvent.findUniqueOrThrow({ where: { eventId } });
    expect(row).toMatchObject({ status: 'DISPATCHED', attempts: 1, lastError: null });

    expect(await run()).toMatchObject({ dispatched: 0 });
    expect(received).toHaveLength(1);
  });

  it('keeps the event when n8n is down and delivers it once n8n is back (no loss)', async () => {
    webhookStatus = 503;
    const { eventId } = await enqueue('t:down');
    expect(await run()).toMatchObject({ retrying: 1 });
    let row = await env.db.outboxEvent.findUniqueOrThrow({ where: { eventId } });
    expect(row.status).toBe('RETRYING');
    expect(row.lastError).toBe('HTTP 503 from WF-01');
    expect(row.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(20_000); // 30 s backoff

    webhookStatus = 200;
    expect(await run()).toMatchObject({ dispatched: 0 }); // not due yet
    const later = () => new Date(Date.now() + 31_000);
    expect(await run(later)).toMatchObject({ dispatched: 1 });
    row = await env.db.outboxEvent.findUniqueOrThrow({ where: { eventId } });
    expect(row).toMatchObject({ status: 'DISPATCHED', attempts: 2 });
  });

  it('treats an unreachable webhook as a retryable failure', async () => {
    const { eventId } = await enqueue('t:unreachable');
    const result = await dispatchDueEvents({
      db: env.db,
      logger,
      target: { ...target, url: 'http://127.0.0.1:1/webhook' },
      fetch: (url, init) => fetch(url, init),
      now: () => new Date(),
    });
    expect(result.retrying).toBe(1);
    const row = await env.db.outboxEvent.findUniqueOrThrow({ where: { eventId } });
    expect(row.lastError).toMatch(/fetch failed|ECONNREFUSED/);
    expect(row.lastError).not.toContain(SECRET);
  });

  it('marks an event DEAD after the max age and notifies Admins in-app, without n8n', async () => {
    webhookStatus = 500;
    const occurredAt = new Date(Date.now() - 25 * 3_600_000);
    const { eventId } = await enqueue('t:dead', { occurredAt });
    await env.admin.query(`UPDATE outbox_events SET created_at = $1 WHERE event_id = $2`, [
      occurredAt,
      eventId,
    ]);
    expect(await run()).toMatchObject({ dead: 1 });
    expect(await env.db.outboxEvent.findUniqueOrThrow({ where: { eventId } })).toMatchObject({
      status: 'DEAD',
    });
    const notices = await env.db.notification.findMany({
      where: { userId: adminId, type: 'integration.event_dead' },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]?.priority).toBe('URGENT');
  });

  it('expires a stale event instead of sending it', async () => {
    const { eventId } = await enqueue('t:expired', { expiresAt: new Date(Date.now() - 1000) });
    expect(await run()).toMatchObject({ expired: 1, dispatched: 0 });
    expect(received).toHaveLength(0);
    expect((await env.db.outboxEvent.findUniqueOrThrow({ where: { eventId } })).status).toBe(
      'EXPIRED',
    );
  });

  it('does nothing when the integration is not configured', async () => {
    await enqueue('t:unconfigured');
    const result = await dispatchDueEvents({
      db: env.db,
      logger,
      target: undefined,
      fetch: () => Promise.reject(new Error('must not be called')),
      now: () => new Date(),
    });
    expect(result).toEqual({ expired: 0, dispatched: 0, retrying: 0, dead: 0 });
  });
});

describe('integration API (/integrations/v1)', () => {
  it('refuses a missing, malformed or unknown key, and a key without the scope', async () => {
    const body = {
      event_id: '00000000-0000-4000-8000-000000000000',
      recipient: recipientId,
      channel: 'email',
    };
    expect((await integration(undefined).claim(body)).status).toBe(401);
    expect((await integration('not-a-key').claim(body)).status).toBe(401);
    expect((await integration(`nqk_${'A'.repeat(43)}`).claim(body)).status).toBe(401);
    expect((await integration(readOnlyKey).claim(body)).status).toBe(403);
  });

  it('refuses browser-style calls (Origin header) even with a valid key', async () => {
    const res = await request(app)
      .post('/integrations/v1/deliveries/claim')
      .set({ Authorization: `Bearer ${n8nKey}`, Origin: APP_ORIGIN })
      .send({});
    expect(res.status).toBe(403);
  });

  it('does not accept the n8n key on business routes', async () => {
    const res = await request(app)
      .get('/api/reports/summary')
      .set({ Authorization: `Bearer ${n8nKey}`, [ORIGIN_SECRET_HEADER]: ORIGIN_SECRET });
    expect(res.status).toBe(401);
    const direct = await request(app)
      .get('/api/reports/summary')
      .set({ Authorization: `Bearer ${n8nKey}` });
    expect(direct.status).toBe(403); // no origin secret
  });

  it('claims once, returns authoritative content, and answers already_sent after SENT', async () => {
    const { eventId } = await enqueue('t:claim');
    const api = integration(n8nKey);
    const first = await api.claim({ event_id: eventId, recipient: recipientId, channel: 'email' });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      status: 'claimed',
      recipient: { email: 'delivered@resend.dev' },
      event: {
        event_id: eventId,
        event_type: 'request.approved',
        data: { request_no: 'PR-2026-00042' },
      },
    });
    const deliveryId = (first.body as { delivery_id: string }).delivery_id;

    // A concurrent run while the claim is live: conflict, so the backend retries later.
    const concurrent = await api.claim({
      event_id: eventId,
      recipient: recipientId,
      channel: 'email',
    });
    expect(concurrent.status).toBe(409);

    expect(
      (await api.result(deliveryId, { status: 'sent', provider_message_id: 'msg_1' })).status,
    ).toBe(204);
    expect(
      (await api.result(deliveryId, { status: 'sent', provider_message_id: 'msg_1' })).status,
    ).toBe(204);
    const again = await api.claim({ event_id: eventId, recipient: recipientId, channel: 'email' });
    expect(again.body).toEqual({ status: 'already_sent' });
    expect(await env.db.notificationDelivery.count({ where: { deliveryKey: eventId } })).toBe(1);
  });

  it('lets a FAILED delivery be claimed again', async () => {
    const { eventId } = await enqueue('t:refail');
    const api = integration(n8nKey);
    const first = await api.claim({ event_id: eventId, recipient: recipientId, channel: 'email' });
    const id = (first.body as { delivery_id: string }).delivery_id;
    await api.result(id, { status: 'failed', error: 'resend 500' });
    const retry = await api.claim({ event_id: eventId, recipient: recipientId, channel: 'email' });
    expect(retry.body).toMatchObject({ status: 'claimed', delivery_id: id });
  });

  it('refuses unknown events and recipients not on the event (forged webhooks are useless)', async () => {
    const { eventId } = await enqueue('t:forged');
    const api = integration(n8nKey);
    const stranger = (await env.make.user()).id;
    expect(
      (
        await api.claim({
          event_id: '00000000-0000-4000-8000-000000000000',
          recipient: recipientId,
          channel: 'email',
        })
      ).status,
    ).toBe(404);
    expect(
      (await api.claim({ event_id: eventId, recipient: stranger, channel: 'email' })).status,
    ).toBe(404);
  });

  it('validates bodies against the contracts', async () => {
    const res = await integration(n8nKey).claim({
      event_id: 'x',
      recipient: recipientId,
      channel: 'sms',
    });
    expect(res.status).toBe(400);
  });
});

describe('Admin integration screen and the bell (/api)', () => {
  const headersFor = async (userId: string) => {
    const session = await createTestSession(env.db, { userId });
    return {
      Cookie: session.cookie,
      'X-CSRF-Token': csrfTokenFor(env.config.AUTH_SECRET, session.sessionId),
      Origin: APP_ORIGIN,
      [ORIGIN_SECRET_HEADER]: ORIGIN_SECRET,
    };
  };

  it('lists events and resends a DEAD one (audited); non-admins are refused', async () => {
    const admin = await headersFor(adminId);
    const { eventId } = await enqueue('t:resend');
    await env.db.outboxEvent.update({
      where: { eventId },
      data: { status: 'DEAD', lastError: 'x' },
    });

    const list = await request(app).get('/api/integration/events?status=DEAD').set(admin);
    expect(list.status).toBe(200);
    expect((list.body as { items: { eventId: string }[] }).items.map((e) => e.eventId)).toContain(
      eventId,
    );

    const user = await headersFor(recipientId);
    expect(
      (await request(app).post(`/api/integration/events/${eventId}/resend`).set(user)).status,
    ).toBe(403);

    const resend = await request(app).post(`/api/integration/events/${eventId}/resend`).set(admin);
    expect(resend.status).toBe(204); // integration.manage has no step-up (contracts)
    const row = await env.db.outboxEvent.findUniqueOrThrow({ where: { eventId } });
    expect(row.status).toBe('RETRYING');
    expect(row.retrySince).not.toBeNull();
    expect(
      await env.db.auditLog.count({
        where: { action: 'integration.event_resent', entityId: eventId },
      }),
    ).toBe(1);
    expect(
      (await request(app).post(`/api/integration/events/${eventId}/resend`).set(admin)).status,
    ).toBe(409);
  });

  it('shows only own notifications and marks them read', async () => {
    const mine = await headersFor(adminId);
    const list = await request(app).get('/api/notifications').set(mine);
    expect(list.status).toBe(200);
    const body = list.body as { items: { id: string }[]; unreadCount: number };
    expect(body.unreadCount).toBeGreaterThan(0);
    const id = body.items[0]?.id ?? '';

    const other = await headersFor(recipientId);
    expect((await request(app).post(`/api/notifications/${id}/read`).set(other)).status).toBe(404);
    expect((await request(app).post(`/api/notifications/${id}/read`).set(mine)).status).toBe(204);
    const after = await request(app).get('/api/notifications?unread=true').set(mine);
    expect((after.body as { items: { id: string }[] }).items.map((n) => n.id)).not.toContain(id);
  });
});
