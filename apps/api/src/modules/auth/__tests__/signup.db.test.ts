// Demo self-registration (owner decision 2026-11-17). The full real journey per role: signup →
// password login → authenticator enrollment (MFA) → the role's actual permissions → logout.
// Also: off by default (404), duplicate email, role validation, password rules, audit.
import { randomBytes } from 'node:crypto';

import {
  type Permission,
  type Role,
  Role as RoleSchema,
  SignupOptionsResponse,
  TotpEnrollResponse,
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
import { can } from '../../../core/index.js';
import { ORIGIN_SECRET_HEADER } from '../../../core/http/security.js';
import { buildModuleRoutes } from '../../index.js';
import { totpAt } from '../crypto/totp.js';
import { createAuthModule, createMemoryMailer } from '../index.js';

let env: CoreTestEnv;
let openApp: Express;
let closedApp: Express;
// Generated per run (never a literal credential in the repository).
const PASSWORD = `demo-${randomBytes(12).toString('hex')}`;

const cookieFrom = (res: request.Response) =>
  ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
    .find((v) => v.startsWith('naqsh_session='))
    ?.split(';')[0];
const call = (
  app: Express,
  method: 'get' | 'post',
  path: string,
  agent: { cookie?: string; csrf?: string } = {},
  body?: object,
) => {
  let r = request(app)
    [method](path)
    .set(ORIGIN_SECRET_HEADER, ORIGIN_SECRET)
    .set('Origin', APP_ORIGIN);
  if (agent.cookie) r = r.set('Cookie', agent.cookie);
  if (agent.csrf) r = r.set('X-CSRF-Token', agent.csrf);
  return body ? r.send(body) : r;
};

// Probes: one read endpoint per permission; the expected status follows the real catalog.
const PROBES: [string, Permission][] = [
  ['/api/settings', 'settings.manage'],
  ['/api/integration/events', 'integration.manage'],
  ['/api/audit-logs', 'audit.read'],
  ['/api/suppliers', 'suppliers.read'],
];

beforeAll(async () => {
  env = await setupCoreDatabase();
  const open = env.deps({ config: { DEMO_OPEN_SIGNUP: true } });
  openApp = createApp(open, {
    routes: buildModuleRoutes(
      open,
      createAuthModule(open, { mailer: createMemoryMailer() }).routes,
    ),
  });
  const closed = env.deps();
  closedApp = createApp(closed, {
    routes: buildModuleRoutes(
      closed,
      createAuthModule(closed, { mailer: createMemoryMailer() }).routes,
    ),
  });
});

afterAll(async () => {
  await env.teardown();
});

describe('demo signup switch', () => {
  it('is off unless DEMO_OPEN_SIGNUP is set', async () => {
    expect(
      SignupOptionsResponse.parse((await call(closedApp, 'get', '/api/auth/signup')).body),
    ).toEqual({ enabled: false, roles: [] });
    const res = await call(
      closedApp,
      'post',
      '/api/auth/signup',
      {},
      { fullName: 'x', email: 'off@example.test', password: PASSWORD, role: 'ADMIN' },
    );
    expect(res.status).toBe(404);
  });

  it('offers every real role when on', async () => {
    const options = SignupOptionsResponse.parse(
      (await call(openApp, 'get', '/api/auth/signup')).body,
    );
    expect(options.enabled).toBe(true);
    expect([...options.roles].sort()).toEqual([...RoleSchema.options].sort());
  });

  it('refuses an unknown role, a weak password and a duplicate email', async () => {
    const base = { fullName: 'تجربة', email: 'dup@example.test', password: PASSWORD };
    expect(
      (await call(openApp, 'post', '/api/auth/signup', {}, { ...base, role: 'SUPERUSER' })).status,
    ).toBe(400);
    expect(
      (
        await call(
          openApp,
          'post',
          '/api/auth/signup',
          {},
          { ...base, role: 'ADMIN', password: 'short' },
        )
      ).status,
    ).toBe(400);
    expect(
      (await call(openApp, 'post', '/api/auth/signup', {}, { ...base, role: 'REQUESTER' })).status,
    ).toBe(201);
    const again = await call(
      openApp,
      'post',
      '/api/auth/signup',
      {},
      { ...base, email: 'DUP@example.test', role: 'ADMIN' },
    );
    expect(again.status).toBe(409);
    expect(await env.db.user.count({ where: { email: 'dup@example.test' } })).toBe(1);
  });
});

describe.each(RoleSchema.options as readonly Role[])('full journey as %s', (role) => {
  it('signs up, signs in with MFA, gets exactly the role permissions, and logs out', async () => {
    const email = `${role.toLowerCase()}@demo.example.test`;
    const signup = await call(
      openApp,
      'post',
      '/api/auth/signup',
      {},
      { fullName: `حساب ${role}`, email, password: PASSWORD, role },
    );
    expect(signup.status).toBe(201);
    const stored = await env.db.user.findUniqueOrThrow({
      where: { email },
      include: { roles: true },
    });
    expect(stored.status).toBe('ACTIVE');
    expect(stored.roles.map((r) => r.role)).toEqual([role]);
    expect(stored.passwordHash).not.toContain(PASSWORD);
    expect(
      await env.db.auditLog.count({
        where: { action: 'user.self_registered', entityId: stored.id },
      }),
    ).toBe(1);

    // Wrong password: refused, no session.
    const wrong = await call(
      openApp,
      'post',
      '/api/auth/login',
      {},
      { email, password: 'not-the-password-123' },
    );
    expect(wrong.status).toBe(401);
    expect(cookieFrom(wrong)).toBeUndefined();

    // Password step, then the mandatory authenticator enrollment.
    const login = await call(openApp, 'post', '/api/auth/login', {}, { email, password: PASSWORD });
    expect(login.status).toBe(200);
    const pre = { cookie: cookieFrom(login) };
    expect((await call(openApp, 'get', '/api/auth/me', pre)).status).toBe(401);
    const enroll = TotpEnrollResponse.parse(
      (await call(openApp, 'post', '/api/auth/mfa/totp/enroll', pre)).body,
    );
    const secret = new URL(enroll.otpauthUri).searchParams.get('secret') ?? '';
    const confirmed = await call(openApp, 'post', '/api/auth/mfa/totp/enroll/confirm', pre, {
      code: totpAt(secret, new Date()),
    });
    expect(confirmed.status).toBe(200);
    const me = confirmed.body as { user: { roles: Role[] }; csrfToken: string };
    expect(me.user.roles).toEqual([role]);
    const agent = { cookie: cookieFrom(confirmed), csrf: me.csrfToken };

    // The session persists across requests (a "refresh").
    expect((await call(openApp, 'get', '/api/auth/me', agent)).status).toBe(200);

    for (const [path, permission] of PROBES) {
      const res = await call(openApp, 'get', path, agent);
      expect([path, res.status]).toEqual([path, can([role], permission) ? 200 : 403]);
    }

    expect((await call(openApp, 'post', '/api/auth/logout', agent)).status).toBe(204);
    expect((await call(openApp, 'get', '/api/auth/me', agent)).status).toBe(401);
  });
});

describe('unauthenticated access', () => {
  it('is refused on protected data', async () => {
    for (const [path] of PROBES) expect((await call(openApp, 'get', path)).status).toBe(401);
  });
});
