// F2 HTTP integration tests against a real PostgreSQL 18 database (§21.1), with the API connected
// as a naqsh_app member. Covers the middleware chain, session guards, the temporary module
// routes, the permission table for F2's endpoints, settings (audited) and the lookups.
import { API_CATALOG, ENUMS, ErrorResponse, PERMISSIONS, type Role } from '@naqsh/contracts';
import type { Express } from 'express';
import request from 'supertest';

import { createApp } from '../../app.js';
import { verifyAuditChain } from '../audit/verify.js';
import { CORRELATION_HEADER } from '../context.js';
import { ORIGIN_SECRET_HEADER } from '../http/security.js';
import { coreRoutes } from '../routes/core.routes.js';
import { createTestSession } from '../testing/test-sessions.js';
import { csrfTokenFor } from '../http/csrf.js';
import {
  APP_ORIGIN,
  type CoreTestEnv,
  ORIGIN_SECRET,
  setupCoreDatabase,
} from './support/core-db.js';

let env: CoreTestEnv;
let app: Express;

beforeAll(async () => {
  env = await setupCoreDatabase();
  app = createApp(env.deps());
});

afterAll(async () => {
  await env.teardown();
});

const MINUTE = 60_000;
const api = (target: Express = app) => ({
  get: (path: string) =>
    request(target).get(path).set(ORIGIN_SECRET_HEADER, ORIGIN_SECRET).set('Origin', APP_ORIGIN),
  patch: (path: string) =>
    request(target).patch(path).set(ORIGIN_SECRET_HEADER, ORIGIN_SECRET).set('Origin', APP_ORIGIN),
  call: (method: string, path: string) =>
    request(target)
      [method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete'](path)
      .set(ORIGIN_SECRET_HEADER, ORIGIN_SECRET)
      .set('Origin', APP_ORIGIN),
});

const expectError = (body: unknown, code: string) => {
  const parsed = ErrorResponse.parse(body);
  expect(parsed.error.code).toBe(code);
  return parsed;
};

/** Session cookie → its CSRF token (F3: state-changing calls of a full session carry it). */
const csrfByCookie = new Map<string, string>();
const headersFor = (cookie: string): Record<string, string> => {
  const csrf = csrfByCookie.get(cookie);
  return csrf ? { Cookie: cookie, 'X-CSRF-Token': csrf } : { Cookie: cookie };
};

const sessionFor = async (roles: Role[], options: { reauthAt?: Date | null } = {}) => {
  const user = await env.make.user({ roles });
  const session = await createTestSession(env.db, { userId: user.id, ...options });
  csrfByCookie.set(session.cookie, csrfTokenFor(env.config.AUTH_SECRET, session.sessionId));
  return { user, cookie: session.cookie, sessionId: session.sessionId };
};

describe('secret header (§14.4)', () => {
  it('rejects a public request without the header', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(403);
    expectError(response.body, 'FORBIDDEN');
  });

  it('rejects a wrong secret, even with a valid session', async () => {
    const { cookie } = await sessionFor(['ADMIN']);
    const response = await request(app)
      .get('/api/settings')
      .set(ORIGIN_SECRET_HEADER, `${ORIGIN_SECRET}x`)
      .set(headersFor(cookie));
    expect(response.status).toBe(403);
  });

  it('rejects unknown paths too, before revealing whether they exist', async () => {
    expect((await request(app).get('/anything')).status).toBe(403);
    expect((await api().get('/anything')).status).toBe(404);
  });
});

describe('health and common middleware', () => {
  it('GET /api/health reports the database without a session', async () => {
    const response = await api().get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', database: 'ok' });
  });

  it('sets the security headers (§14.5)', async () => {
    const response = await api().get('/api/health');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('echoes a safe correlation id and puts it in error bodies', async () => {
    const ok = await api().get('/api/health').set(CORRELATION_HEADER, 'cor_test-1');
    expect(ok.headers[CORRELATION_HEADER]).toBe('cor_test-1');

    const rejected = await api().get('/api/settings').set(CORRELATION_HEADER, 'bad id <x>');
    const header = String(rejected.headers[CORRELATION_HEADER]);
    expect(header).toMatch(/^cor_[0-9a-f-]{36}$/);
    expect(expectError(rejected.body, 'UNAUTHENTICATED').error.correlationId).toBe(header);
  });

  it('answers malformed JSON with VALIDATION_FAILED, not a crash', async () => {
    const { cookie } = await sessionFor(['ADMIN'], { reauthAt: new Date() });
    const response = await api()
      .patch('/api/settings/CFG-09.reauth_window_minutes')
      .set(headersFor(cookie))
      .set('Content-Type', 'application/json')
      .send('{"value":');
    expect(response.status).toBe(400);
    expectError(response.body, 'VALIDATION_FAILED');
  });

  it('rate-limits per client address, trusting the forwarded address only with the secret', async () => {
    const limited = createApp(env.deps({ config: { RATE_LIMIT_MAX: 2 } }));
    const from = (ip: string) => api(limited).get('/api/health').set('X-Forwarded-For', ip);
    expect((await from('203.0.113.1')).status).toBe(200);
    expect((await from('203.0.113.1')).status).toBe(200);
    const third = await from('203.0.113.1');
    expect(third.status).toBe(429);
    expectError(third.body, 'RATE_LIMITED');
    expect((await from('203.0.113.2')).status).toBe(200);
  });
});

describe('temporary module routes (F2 acceptance: valid session required, then 501)', () => {
  const placeholders = API_CATALOG.filter(
    (endpoint) => endpoint.owner !== 'F2' && endpoint.path.startsWith('/api/'),
  ).map(
    (endpoint) =>
      [
        endpoint.method,
        endpoint.path.replace(/\{(\w+)\}/g, (_match, name: string) =>
          name === 'requestNo'
            ? 'PR-2026-00001'
            : name === 'role'
              ? 'REQUESTER'
              : '0196f1a0-0000-7000-8000-000000000001',
        ),
        endpoint.owner,
      ] as const,
  );
  let cookie: string;

  beforeAll(async () => {
    ({ cookie } = await sessionFor(['REQUESTER']));
  });

  it('covers every /api endpoint the catalog assigns to a later phase', () => {
    const later = API_CATALOG.filter((e) => e.owner !== 'F2' && e.path.startsWith('/api/'));
    expect(placeholders).toHaveLength(later.length);
    expect(new Set(later.map((e) => e.owner)).size).toBeGreaterThan(5);
  });

  it.each(placeholders)('%s %s (%s): 401 without a session, 501 with one', async (method, path) => {
    const anonymous = await api().call(method, path);
    expect(anonymous.status).toBe(401);
    expectError(anonymous.body, 'UNAUTHENTICATED');

    const authenticated = await api().call(method, path).set(headersFor(cookie));
    expect(authenticated.status).toBe(501);
    expectError(authenticated.body, 'NOT_IMPLEMENTED');
  });

  it('opens no integration route and no secret bypass for /integrations (N1, §12.6)', async () => {
    const anonymous = await request(app).post('/integrations/v1/deliveries/claim').send({});
    expect(anonymous.status).toBe(403);
    expectError(anonymous.body, 'FORBIDDEN');
    const withSecret = await api().call('POST', '/integrations/v1/deliveries/claim').send({});
    expect(withSecret.status).toBe(404);
  });
});

describe('session reading (§14.2, CFG-09)', () => {
  const path = '/api/lookups/suppliers';

  it('accepts a valid MFA session and refreshes its activity', async () => {
    const user = await env.make.user();
    const before = new Date(Date.now() - 20 * MINUTE);
    const session = await createTestSession(env.db, { userId: user.id, lastActivityAt: before });
    expect((await api().get(path).set(headersFor(session.cookie))).status).toBe(200);
    const row = await env.db.session.findUniqueOrThrow({ where: { id: session.sessionId } });
    expect(row.lastActivityAt.getTime()).toBeGreaterThan(before.getTime() + 19 * MINUTE);
  });

  it.each([
    ['no cookie', undefined],
    ['an unknown token', 'naqsh_session=' + 'A'.repeat(43)],
    ['a malformed token', 'naqsh_session=%%%'],
  ])('rejects %s', async (_name, cookie) => {
    const call = api().get(path);
    const response = await (cookie ? call.set(headersFor(cookie)) : call);
    expect(response.status).toBe(401);
  });

  it.each([
    ['revoked', { revokedAt: new Date() }],
    ['past its absolute expiry', { expiresAt: new Date(Date.now() - 1000) }],
    ['idle for 31 minutes', { lastActivityAt: new Date(Date.now() - 31 * MINUTE) }],
    ['without completed MFA', { mfa: false }],
  ])('rejects a session that is %s', async (_name, options) => {
    const user = await env.make.user();
    const session = await createTestSession(env.db, { userId: user.id, ...options });
    const response = await api().get(path).set(headersFor(session.cookie));
    expect(response.status).toBe(401);
    expectError(response.body, 'UNAUTHENTICATED');
  });

  it('rejects the session of a disabled user', async () => {
    const user = await env.make.user();
    const session = await createTestSession(env.db, { userId: user.id });
    await env.db.user.update({ where: { id: user.id }, data: { status: 'DISABLED' } });
    expect((await api().get(path).set(headersFor(session.cookie))).status).toBe(401);
  });

  it('reads the inactivity limit from app_settings', async () => {
    const user = await env.make.user();
    const session = await createTestSession(env.db, {
      userId: user.id,
      lastActivityAt: new Date(Date.now() - 45 * MINUTE),
    });
    await env.db.appSetting.create({ data: { key: 'CFG-09.inactivity_minutes', value: 60 } });
    try {
      expect((await api().get(path).set(headersFor(session.cookie))).status).toBe(200);
    } finally {
      await env.db.appSetting.delete({ where: { key: 'CFG-09.inactivity_minutes' } });
    }
  });
});

describe('permission table for F2 endpoints (every role)', () => {
  const ROLES = ENUMS.Role;
  const holders = (permission: keyof typeof PERMISSIONS) =>
    ROLES.filter((role) => role in PERMISSIONS[permission].grants);

  it.each(ROLES)('%s', async (role) => {
    const { cookie } = await sessionFor([role], { reauthAt: new Date() });
    const status = async (method: string, path: string, body?: object) =>
      (await api().call(method, path).set(headersFor(cookie)).send(body)).status;

    expect(await status('GET', '/api/lookups/projects')).toBe(200);
    expect(await status('GET', '/api/lookups/suppliers')).toBe(200);
    expect(await status('GET', '/api/lookups/users')).toBe(
      holders('users.manage').includes(role) ? 200 : 403,
    );
    expect(await status('GET', '/api/settings')).toBe(
      holders('settings.manage').includes(role) ? 200 : 403,
    );
    expect(
      await status('PATCH', '/api/settings/CFG-09.absolute_session_hours', {
        value: 8,
        reason: 'table test',
      }),
    ).toBe(holders('settings.manage').includes(role) ? 200 : 403);
  });

  it('the F2 catalog entries are all implemented by the core', () => {
    const f2 = API_CATALOG.filter((e) => e.owner === 'F2').map((e) => `${e.method} ${e.path}`);
    expect(coreRoutes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(f2.sort());
  });
});

describe('settings (§16.3): step-up and audit', () => {
  it('requires a fresh re-authentication to change a value (§14.3)', async () => {
    for (const reauthAt of [null, new Date(Date.now() - 11 * MINUTE)]) {
      const { cookie } = await sessionFor(['ADMIN'], { reauthAt });
      const response = await api()
        .patch('/api/settings/CFG-09.reauth_window_minutes')
        .set(headersFor(cookie))
        .send({ value: 4, reason: 'needs step-up' });
      expect(response.status).toBe(401);
      expectError(response.body, 'REAUTH_REQUIRED');
    }
  });

  it('reading the settings does not need step-up', async () => {
    const { cookie } = await sessionFor(['ADMIN']);
    const response = await api().get('/api/settings').set(headersFor(cookie));
    expect(response.status).toBe(200);
    const items = (
      response.body as { items: { key: string; value: unknown; isDefault: boolean }[] }
    ).items;
    expect(items.find((item) => item.key === 'CFG-09.reauth_window_minutes')).toMatchObject({
      value: 10,
    });
  });

  it('stores the change and writes an audit entry in the same transaction', async () => {
    const { user, cookie } = await sessionFor(['ADMIN'], { reauthAt: new Date() });
    const response = await api()
      .patch('/api/settings/CFG-09.reauth_window_minutes')
      .set(headersFor(cookie))
      .set(CORRELATION_HEADER, 'cor_settings_change')
      .send({ value: 4, reason: 'Board decision' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      key: 'CFG-09.reauth_window_minutes',
      value: 4,
      isDefault: false,
    });

    const stored = await env.db.appSetting.findUniqueOrThrow({
      where: { key: 'CFG-09.reauth_window_minutes' },
    });
    expect(stored).toMatchObject({ value: 4, updatedById: user.id });

    const entry = await env.db.auditLog.findFirstOrThrow({
      where: { action: 'settings.updated', entityId: 'CFG-09.reauth_window_minutes' },
      orderBy: { seq: 'desc' },
    });
    expect(entry).toMatchObject({
      actorType: 'PRINCIPAL',
      actorUserId: user.id,
      entityType: 'app_setting',
      correlationId: 'cor_settings_change',
      changes: { key: 'CFG-09.reauth_window_minutes', from: 10, to: 4, reason: 'Board decision' },
    });
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });

  it.each([
    [
      'an invalid value',
      '/api/settings/CFG-09.reauth_window_minutes',
      { value: 0, reason: 'x' },
      400,
      'VALIDATION_FAILED',
    ],
    [
      'a missing reason',
      '/api/settings/CFG-09.reauth_window_minutes',
      { value: 3 },
      400,
      'VALIDATION_FAILED',
    ],
    [
      'an extra field',
      '/api/settings/CFG-09.reauth_window_minutes',
      { value: 3, reason: 'x', by: 'me' },
      400,
      'VALIDATION_FAILED',
    ],
    [
      'a malformed key',
      '/api/settings/quote_count',
      { value: 3, reason: 'x' },
      400,
      'VALIDATION_FAILED',
    ],
    ['an unknown key', '/api/settings/CFG-99.nothing', { value: 3, reason: 'x' }, 404, 'NOT_FOUND'],
    ['a code-owned value', '/api/settings/CFG-01', { value: 'v3', reason: 'x' }, 404, 'NOT_FOUND'],
  ])('rejects %s without writing anything', async (_name, path, body, status, code) => {
    const { cookie } = await sessionFor(['ADMIN'], { reauthAt: new Date() });
    const auditBefore = await env.db.auditLog.count();
    const response = await api().patch(path).set(headersFor(cookie)).send(body);
    expect(response.status).toBe(status);
    expectError(response.body, code);
    expect(await env.db.auditLog.count()).toBe(auditBefore);
  });
});

describe('lookups', () => {
  it('projects: requesters and PMs see their ACTIVE projects only; all-scope roles see all', async () => {
    const requester = await env.make.user({ roles: ['REQUESTER'] });
    const pm = await env.make.user({ roles: ['PROJECT_MANAGER'] });
    const mine = await env.make.project({ memberIds: [requester.id] });
    const managed = await env.make.project({ primaryPmId: pm.id });
    const archived = await env.make.project({ memberIds: [requester.id] });
    await env.db.project.update({
      where: { id: archived.id },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
    });
    const other = await env.make.project();

    const ids = async (userId: string) => {
      const session = await createTestSession(env.db, { userId });
      const response = await api().get('/api/lookups/projects').set(headersFor(session.cookie));
      expect(response.status).toBe(200);
      return (response.body as { items: { id: string; label: string }[] }).items.map(
        (item) => item.id,
      );
    };

    expect(await ids(requester.id)).toEqual([mine.id]);
    expect(await ids(pm.id)).toEqual([managed.id]);
    const finance = await env.make.user({ roles: ['FINANCE_MANAGER'] });
    const all = await ids(finance.id);
    expect(all).toEqual(expect.arrayContaining([mine.id, managed.id, other.id]));
    expect(all).not.toContain(archived.id);
  });

  it('suppliers: ACTIVE only', async () => {
    const admin = await env.make.user({ roles: ['ADMIN'] });
    const active = await env.make.supplier({ createdById: admin.id, status: 'ACTIVE' });
    const pending = await env.make.supplier({ createdById: admin.id, status: 'PENDING_APPROVAL' });
    const { cookie } = await sessionFor(['REQUESTER']);
    const response = await api().get('/api/lookups/suppliers').set(headersFor(cookie));
    const items = (response.body as { items: { id: string }[] }).items.map((item) => item.id);
    expect(items).toContain(active.id);
    expect(items).not.toContain(pending.id);
  });

  it('users: id and name only, no email (ND-26)', async () => {
    const { cookie } = await sessionFor(['ADMIN']);
    const response = await api().get('/api/lookups/users').set(headersFor(cookie));
    expect(response.status).toBe(200);
    const items = (response.body as { items: Record<string, unknown>[] }).items;
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(['id', 'label']);
      expect(String(item['label'])).not.toContain('@');
    }
  });
});
