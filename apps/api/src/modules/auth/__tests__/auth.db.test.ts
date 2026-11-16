// F3 integration tests against real PostgreSQL (§21.1): invitation, two-step login with TOTP and
// email OTP, enrollment, sessions (inactivity, absolute limit, rotation, logout), step-up, CSRF,
// password reset and MFA recovery (sessions revoked, notices), first admin, auth_events, audit.
import {
  ErrorResponse,
  LoginResponse,
  MeResponse,
  type Role,
  TotpEnrollResponse,
} from '@naqsh/contracts';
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
import { ORIGIN_SECRET_HEADER } from '../../../core/http/security.js';
import { createFirstAdmin } from '../auth.service.js';
import { hashPassword } from '../crypto/password.js';
import { createSecretBox } from '../crypto/secrets.js';
import { base32Decode, generateTotpSecret, totpAt } from '../crypto/totp.js';
import { createAuthModule, createMemoryMailer } from '../index.js';

let env: CoreTestEnv;
let app: Express;
let clock: Date;
const mailer = createMemoryMailer();
const PASSWORD = 'amber-falcon-river-42';

const tick = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
const MINUTE = 60_000;

beforeAll(async () => {
  env = await setupCoreDatabase();
  clock = new Date('2026-11-16T08:00:00.000Z');
  const core = env.deps({ now: () => clock });
  const auth = createAuthModule(core, { mailer });
  app = createApp(core, { routes: [...auth.routes] });
});

afterAll(async () => {
  await env.teardown();
});

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

interface Agent {
  cookie?: string;
  csrf?: string;
}

const cookieFrom = (response: request.Response): string | undefined => {
  const header = response.headers['set-cookie'] as unknown as string[] | undefined;
  const line = header?.find((value) => value.startsWith('naqsh_session='));
  return line?.split(';')[0];
};

const send = (
  agent: Agent,
  method: 'get' | 'post' | 'patch',
  path: string,
  body?: unknown,
  extra: Record<string, string> = {},
) => {
  let call = request(app)
    [method](path)
    .set(ORIGIN_SECRET_HEADER, ORIGIN_SECRET)
    .set('Origin', APP_ORIGIN);
  if (agent.cookie) call = call.set('Cookie', agent.cookie);
  if (agent.csrf) call = call.set('X-CSRF-Token', agent.csrf);
  for (const [key, value] of Object.entries(extra)) call = call.set(key, value);
  return body === undefined ? call : call.send(body as object);
};

const expectError = (response: request.Response, status: number, code: string) => {
  expect(response.status).toBe(status);
  expect(ErrorResponse.parse(response.body).error.code).toBe(code);
};

const box = () => createSecretBox(env.config.TOTP_ENCRYPTION_KEY);

/** An ACTIVE user with a password and an enrolled authenticator. */
const enrolledUser = async (roles: Role[] = ['REQUESTER']) => {
  const user = await env.make.user({ roles });
  const secret = generateTotpSecret();
  await env.db.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword(PASSWORD),
      totpSecretEnc: box().seal(secret),
      mfaEnabled: true,
    },
  });
  return { ...user, secret };
};

/** Password step + TOTP step. Advances the clock one TOTP step first (replay protection). */
const signIn = async (email: string, secret: string): Promise<Agent> => {
  tick(31_000);
  const agent: Agent = {};
  const login = await send(agent, 'post', '/api/auth/login', { email, password: PASSWORD });
  expect(login.status).toBe(200);
  agent.cookie = cookieFrom(login);
  const verified = await send(agent, 'post', '/api/auth/mfa/totp/verify', {
    code: totpAt(secret, clock),
  });
  expect(verified.status).toBe(200);
  const me = MeResponse.parse(verified.body);
  return { cookie: cookieFrom(verified), csrf: me.csrfToken };
};

const lastMailTo = (to: string, template: string) => {
  const message = [...mailer.sent].reverse().find((m) => m.to === to && m.template === template);
  if (!message) throw new Error(`no ${template} mail to ${to}`);
  return message;
};
const tokenFromLink = (text: string) => decodeURIComponent(/#token=([^\s]+)/.exec(text)?.[1] ?? '');
const codeFromMail = (text: string) => /(\d{6})/.exec(text)?.[1] ?? '';

// ---------------------------------------------------------------------------------------------

describe('first admin, invitation and enrollment (§14.1, §14.2)', () => {
  it('creates the first admin once, then the invited admin sets a password and enrolls TOTP', async () => {
    // A separate empty database is not available here, so check the guard first: users exist?
    const existing = await env.db.user.count();
    if (existing > 0) {
      await expect(
        createFirstAdmin(
          { db: env.db, config: env.config },
          { email: 'x@y.test', fullName: 'X' },
          'cor_t',
          clock,
        ),
      ).rejects.toThrow(/not empty/);
      return;
    }
    const first = await createFirstAdmin(
      { db: env.db, config: env.config },
      { email: 'Admin@Example.test', fullName: 'المسؤول الأول' },
      'cor_first_admin',
      clock,
    );
    expect(first.link).toMatch(new RegExp(`^${APP_ORIGIN}/invite#token=`));
    await expect(
      createFirstAdmin(
        { db: env.db, config: env.config },
        { email: 'b@y.test', fullName: 'B' },
        'cor_t',
        clock,
      ),
    ).rejects.toThrow(/not empty/);

    const token = tokenFromLink(first.link);
    expectError(
      await send({}, 'post', '/api/auth/invitations/accept', { token, password: 'Password2026!!' }),
      400,
      'VALIDATION_FAILED',
    );
    // The weak attempt did not consume the link (the transaction rolled back).
    expect(
      (await send({}, 'post', '/api/auth/invitations/accept', { token, password: PASSWORD }))
        .status,
    ).toBe(204);
    expectError(
      await send({}, 'post', '/api/auth/invitations/accept', { token, password: PASSWORD }),
      400,
      'VALIDATION_FAILED',
    );

    // Login: password accepted, enrollment required, email OTP not offered (D-39).
    const agent: Agent = {};
    const login = await send(agent, 'post', '/api/auth/login', {
      email: 'admin@example.test',
      password: PASSWORD,
    });
    expect(LoginResponse.parse(login.body)).toEqual({
      mfaRequired: true,
      methods: ['TOTP'],
      totpEnrolled: false,
    });
    agent.cookie = cookieFrom(login);

    // No access before MFA, not even /me.
    expectError(await send(agent, 'get', '/api/auth/me'), 401, 'UNAUTHENTICATED');
    expectError(await send(agent, 'get', '/api/settings'), 401, 'UNAUTHENTICATED');
    expectError(
      await send(agent, 'post', '/api/auth/mfa/email-otp/request'),
      409,
      'STATE_CONFLICT',
    );

    const enroll = TotpEnrollResponse.parse(
      (await send(agent, 'post', '/api/auth/mfa/totp/enroll')).body,
    );
    const secret = new URL(enroll.otpauthUri).searchParams.get('secret') ?? '';
    expect(base32Decode(secret)).toHaveLength(20);
    expectError(
      await send(agent, 'post', '/api/auth/mfa/totp/enroll/confirm', { code: '000000' }),
      400,
      'VALIDATION_FAILED',
    );
    const confirmed = await send(agent, 'post', '/api/auth/mfa/totp/enroll/confirm', {
      code: totpAt(secret, clock),
    });
    expect(confirmed.status).toBe(200);
    const me = MeResponse.parse(confirmed.body);
    expect(me.user.roles).toEqual(['ADMIN']);

    // The pre-MFA session was replaced (new token), and the new one works.
    const full = cookieFrom(confirmed);
    expect(full).toBeDefined();
    expect(full).not.toBe(agent.cookie);
    expectError(await send(agent, 'get', '/api/auth/me'), 401, 'UNAUTHENTICATED');
    expect((await send({ cookie: full }, 'get', '/api/auth/me')).status).toBe(200);

    // Enrolled users can't re-enroll with just a password.
    tick(31_000);
    const again: Agent = {};
    const second = await send(again, 'post', '/api/auth/login', {
      email: 'admin@example.test',
      password: PASSWORD,
    });
    again.cookie = cookieFrom(second);
    expect(LoginResponse.parse(second.body).methods).toEqual(['TOTP', 'EMAIL_OTP']);
    expectError(await send(again, 'post', '/api/auth/mfa/totp/enroll'), 409, 'STATE_CONFLICT');

    const audit = await env.db.auditLog.findMany({
      where: { entityId: first.userId },
      orderBy: { seq: 'asc' },
    });
    expect(audit.map((entry) => entry.action)).toEqual([
      'user.first_admin_created',
      'user.invitation_accepted',
      'user.mfa_enrolled',
    ]);
  });
});

describe('login and auth_events (§14.2, D-42)', () => {
  it('gives the same answer for an unknown email and a wrong password, and records both', async () => {
    const user = await enrolledUser();
    const unknown = await send({}, 'post', '/api/auth/login', {
      email: 'nobody@example.test',
      password: PASSWORD,
    });
    const wrong = await send({}, 'post', '/api/auth/login', {
      email: user.email,
      password: 'not-the-password-1',
    });
    expectError(unknown, 401, 'UNAUTHENTICATED');
    expectError(wrong, 401, 'UNAUTHENTICATED');
    expect(ErrorResponse.parse(unknown.body).error.message).toBe(
      ErrorResponse.parse(wrong.body).error.message,
    );
    expect(cookieFrom(wrong)).toBeUndefined();

    const events = await env.db.authEvent.findMany({
      where: { emailAttempted: { in: ['nobody@example.test', user.email] } },
      orderBy: { occurredAt: 'asc' },
    });
    expect(events.map((e) => [e.success, e.reason])).toEqual([
      [false, 'unknown_email'],
      [false, 'bad_password'],
    ]);
    // No IP address column exists at all (D-42).
    expect(Object.keys(events[0] ?? {})).not.toContain('ip');
  });

  it('refuses a disabled user even with the right password', async () => {
    const user = await enrolledUser();
    await env.db.user.update({ where: { id: user.id }, data: { status: 'DISABLED' } });
    expectError(
      await send({}, 'post', '/api/auth/login', { email: user.email, password: PASSWORD }),
      401,
      'UNAUTHENTICATED',
    );
  });

  it('sets a first-party HttpOnly, Secure, SameSite=Lax cookie without Domain (§14.4)', async () => {
    const user = await enrolledUser();
    const login = await send({}, 'post', '/api/auth/login', {
      email: user.email,
      password: PASSWORD,
    });
    const line = (login.headers['set-cookie'] as unknown as string[])[0] ?? '';
    expect(line).toMatch(/HttpOnly/);
    expect(line).toMatch(/Secure/);
    expect(line).toMatch(/SameSite=Lax/);
    expect(line).toMatch(/Path=\//);
    expect(line).not.toMatch(/Domain=/i);
    expect(login.headers['cache-control']).toBe('no-store');
  });
});

describe('TOTP verification (D-39)', () => {
  it('rejects a replayed code and caps wrong codes per CFG-10', async () => {
    const user = await enrolledUser();
    await signIn(user.email, user.secret);
    // Same time step again: the code was already used.
    const agent: Agent = {};
    const login = await send(agent, 'post', '/api/auth/login', {
      email: user.email,
      password: PASSWORD,
    });
    agent.cookie = cookieFrom(login);
    expectError(
      await send(agent, 'post', '/api/auth/mfa/totp/verify', { code: totpAt(user.secret, clock) }),
      400,
      'VALIDATION_FAILED',
    );
    // 4 more failures reach the cap of 5; the next attempt is refused and the session revoked.
    for (let i = 0; i < 4; i += 1) {
      expectError(
        await send(agent, 'post', '/api/auth/mfa/totp/verify', { code: '000000' }),
        400,
        'VALIDATION_FAILED',
      );
    }
    tick(31_000);
    expectError(
      await send(agent, 'post', '/api/auth/mfa/totp/verify', { code: totpAt(user.secret, clock) }),
      429,
      'RATE_LIMITED',
    );
    expectError(
      await send(agent, 'post', '/api/auth/mfa/totp/verify', { code: '123456' }),
      401,
      'UNAUTHENTICATED',
    );
  });

  it('the pre-MFA session expires after the OTP validity (CFG-10)', async () => {
    const user = await enrolledUser();
    tick(31_000);
    const agent: Agent = {};
    agent.cookie = cookieFrom(
      await send(agent, 'post', '/api/auth/login', { email: user.email, password: PASSWORD }),
    );
    tick(11 * MINUTE);
    expectError(
      await send(agent, 'post', '/api/auth/mfa/totp/verify', { code: totpAt(user.secret, clock) }),
      401,
      'UNAUTHENTICATED',
    );
  });
});

describe('sessions (D-40, ND-12, CFG-09)', () => {
  it('slides with activity and ends after 30 minutes of inactivity', async () => {
    const user = await enrolledUser();
    const agent = await signIn(user.email, user.secret);
    tick(29 * MINUTE);
    expect((await send(agent, 'get', '/api/auth/me')).status).toBe(200);
    tick(29 * MINUTE);
    expect((await send(agent, 'get', '/api/auth/me')).status).toBe(200);
    tick(31 * MINUTE);
    expectError(await send(agent, 'get', '/api/auth/me'), 401, 'UNAUTHENTICATED');
  });

  it('ends at the 8-hour absolute limit even with activity', async () => {
    const user = await enrolledUser();
    const agent = await signIn(user.email, user.secret);
    const me = MeResponse.parse((await send(agent, 'get', '/api/auth/me')).body);
    expect(new Date(me.session.expiresAt).getTime() - clock.getTime()).toBe(8 * 60 * MINUTE);
    for (let i = 0; i < 16; i += 1) {
      tick(29 * MINUTE);
      await send(agent, 'get', '/api/auth/me');
    }
    tick(29 * MINUTE); // 8 h 15 min after sign-in
    expectError(await send(agent, 'get', '/api/auth/me'), 401, 'UNAUTHENTICATED');
  });

  it('logout revokes the session and needs the CSRF token and an allowed Origin (§14.4)', async () => {
    const user = await enrolledUser();
    const agent = await signIn(user.email, user.secret);
    expectError(
      await send({ cookie: agent.cookie }, 'post', '/api/auth/logout'),
      403,
      'CSRF_INVALID',
    );
    expectError(
      await send({ ...agent, csrf: 'x'.repeat(43) }, 'post', '/api/auth/logout'),
      403,
      'CSRF_INVALID',
    );
    expectError(
      await send(agent, 'post', '/api/auth/logout', undefined, { Origin: 'https://evil.example' }),
      403,
      'CSRF_INVALID',
    );
    expect((await send(agent, 'post', '/api/auth/logout')).status).toBe(204);
    expectError(await send(agent, 'get', '/api/auth/me'), 401, 'UNAUTHENTICATED');
  });

  it('a CSRF token from another session is refused', async () => {
    const one = await enrolledUser();
    const two = await enrolledUser();
    const a = await signIn(one.email, one.secret);
    const b = await signIn(two.email, two.secret);
    expectError(
      await send({ cookie: a.cookie, csrf: b.csrf }, 'post', '/api/auth/logout'),
      403,
      'CSRF_INVALID',
    );
  });

  it('a request with no Origin is accepted only when the browser says same-origin', async () => {
    const forgot = (headers: Record<string, string>) =>
      request(app)
        .post('/api/auth/password/forgot')
        .set(ORIGIN_SECRET_HEADER, ORIGIN_SECRET)
        .set(headers)
        .send({ email: 'nobody@example.test' });
    expectError(await forgot({}), 403, 'CSRF_INVALID');
    expect((await forgot({ 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
    expectError(await forgot({ 'Sec-Fetch-Site': 'cross-site' }), 403, 'CSRF_INVALID');
  });
});

describe('step-up re-authentication (§14.3, ND-11)', () => {
  it('a sensitive operation needs an MFA code within 10 minutes', async () => {
    const admin = await enrolledUser(['ADMIN']);
    const agent = await signIn(admin.email, admin.secret);
    const patch = () =>
      send(agent, 'patch', '/api/settings/CFG-02', { value: 3, reason: 'Confirm the default' });

    // Sign-in MFA counts as fresh for the window.
    const fresh = await patch();
    expect(fresh.status).toBe(200);
    tick(11 * MINUTE);
    await send(agent, 'get', '/api/auth/me'); // stay active
    expectError(await patch(), 401, 'REAUTH_REQUIRED');

    expectError(
      await send(agent, 'post', '/api/auth/reauth', { code: '000000' }),
      400,
      'VALIDATION_FAILED',
    );
    tick(31_000);
    expect(
      (await send(agent, 'post', '/api/auth/reauth', { code: totpAt(admin.secret, clock) })).status,
    ).toBe(204);
    const me = MeResponse.parse((await send(agent, 'get', '/api/auth/me')).body);
    expect(me.session.reauthValidUntil).toBe(new Date(clock.getTime() + 10 * MINUTE).toISOString());
    expect((await patch()).status).toBe(200);
  });
});

describe('email OTP fallback (D-39, CFG-10)', () => {
  it('signs in with a code sent by email; wrong codes count and the code is single-use', async () => {
    const user = await enrolledUser();
    tick(31_000);
    const agent: Agent = {};
    agent.cookie = cookieFrom(
      await send(agent, 'post', '/api/auth/login', { email: user.email, password: PASSWORD }),
    );
    expect((await send(agent, 'post', '/api/auth/mfa/email-otp/request')).body).toEqual({
      accepted: true,
    });
    const code = codeFromMail(lastMailTo(user.email, 'email_otp').text);
    const wrong = code === '000000' ? '000001' : '000000';
    expectError(
      await send(agent, 'post', '/api/auth/mfa/email-otp/verify', { code: wrong }),
      400,
      'VALIDATION_FAILED',
    );
    const ok = await send(agent, 'post', '/api/auth/mfa/email-otp/verify', { code });
    expect(ok.status).toBe(200);
    const token = await env.db.oneTimeToken.findFirst({
      where: { userId: user.id, purpose: 'EMAIL_OTP' },
    });
    expect(token?.attempts).toBe(1);
    expect(token?.usedAt).not.toBeNull();
    // The stored value is a keyed hash, never the code.
    expect(token?.tokenHash).not.toContain(code);
  });

  it('expires the code after 5 wrong attempts', async () => {
    const user = await enrolledUser();
    tick(31_000);
    const agent: Agent = {};
    agent.cookie = cookieFrom(
      await send(agent, 'post', '/api/auth/login', { email: user.email, password: PASSWORD }),
    );
    await send(agent, 'post', '/api/auth/mfa/email-otp/request');
    const code = codeFromMail(lastMailTo(user.email, 'email_otp').text);
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i += 1)
      await send(agent, 'post', '/api/auth/mfa/email-otp/verify', { code: wrong });
    expectError(
      await send(agent, 'post', '/api/auth/mfa/email-otp/verify', { code }),
      400,
      'VALIDATION_FAILED',
    );
  });
});

describe('password reset (D-41, D-49)', () => {
  it('answers the same for unknown emails and resets with a one-time link that revokes sessions', async () => {
    const user = await enrolledUser();
    const other = await signIn(user.email, user.secret);
    const before = mailer.sent.length;
    expect(
      (await send({}, 'post', '/api/auth/password/forgot', { email: 'ghost@example.test' })).body,
    ).toEqual({ accepted: true });
    expect(mailer.sent.length).toBe(before);

    expect(
      (await send({}, 'post', '/api/auth/password/forgot', { email: user.email.toUpperCase() }))
        .body,
    ).toEqual({ accepted: true });
    const token = tokenFromLink(lastMailTo(user.email, 'password_reset').text);
    const newPassword = 'violet-harbor-lamp-77';
    expect(
      (await send({}, 'post', '/api/auth/password/reset', { token, password: newPassword })).status,
    ).toBe(204);
    expectError(
      await send({}, 'post', '/api/auth/password/reset', { token, password: newPassword }),
      400,
      'VALIDATION_FAILED',
    );

    expectError(await send(other, 'get', '/api/auth/me'), 401, 'UNAUTHENTICATED');
    expect(lastMailTo(user.email, 'password_changed')).toBeDefined();
    expectError(
      await send({}, 'post', '/api/auth/login', { email: user.email, password: PASSWORD }),
      401,
      'UNAUTHENTICATED',
    );
    expect(
      (await send({}, 'post', '/api/auth/login', { email: user.email, password: newPassword }))
        .status,
    ).toBe(200);
    expect(
      await env.db.auditLog.count({ where: { entityId: user.id, action: 'user.password_reset' } }),
    ).toBe(1);
  });

  it('an expired reset link is refused', async () => {
    const user = await enrolledUser();
    await send({}, 'post', '/api/auth/password/forgot', { email: user.email });
    const token = tokenFromLink(lastMailTo(user.email, 'password_reset').text);
    tick(61 * MINUTE);
    expectError(
      await send({}, 'post', '/api/auth/password/reset', {
        token,
        password: 'violet-harbor-lamp-78',
      }),
      400,
      'VALIDATION_FAILED',
    );
  });
});

describe('MFA recovery (ND-13, D-41)', () => {
  it('revokes other sessions, notifies the user and Senior Management for a financial role, then re-enrolls', async () => {
    const finance = await enrolledUser(['FINANCE_MANAGER']);
    const manager = await enrolledUser(['SENIOR_MANAGEMENT']);
    const existing = await signIn(finance.email, finance.secret);

    tick(31_000);
    const agent: Agent = {};
    agent.cookie = cookieFrom(
      await send(agent, 'post', '/api/auth/login', { email: finance.email, password: PASSWORD }),
    );
    await send(agent, 'post', '/api/auth/mfa/email-otp/request');
    const code = codeFromMail(lastMailTo(finance.email, 'email_otp').text);
    const recovered = await send(agent, 'post', '/api/auth/mfa/recovery', { code });
    expect(recovered.status).toBe(200);
    const secret =
      new URL(TotpEnrollResponse.parse(recovered.body).otpauthUri).searchParams.get('secret') ?? '';

    expectError(await send(existing, 'get', '/api/auth/me'), 401, 'UNAUTHENTICATED');
    expect(lastMailTo(finance.email, 'mfa_recovered')).toBeDefined();
    expect(lastMailTo(manager.email, 'mfa_recovered_management')).toBeDefined();
    expect(
      await env.db.notification.count({
        where: { userId: manager.id, type: 'auth.mfa_recovered' },
      }),
    ).toBe(1);

    // The old authenticator no longer works; the new one must be confirmed.
    const confirmed = await send(agent, 'post', '/api/auth/mfa/totp/enroll/confirm', {
      code: totpAt(secret, clock),
    });
    expect(confirmed.status).toBe(200);
    const actions = (
      await env.db.auditLog.findMany({ where: { entityId: finance.id }, orderBy: { seq: 'asc' } })
    ).map((a) => a.action);
    expect(actions).toEqual(['user.mfa_recovered', 'user.mfa_enrolled']);
  });

  it('a non-financial user is recovered without notifying management', async () => {
    const user = await enrolledUser(['REQUESTER']);
    tick(31_000);
    const agent: Agent = {};
    agent.cookie = cookieFrom(
      await send(agent, 'post', '/api/auth/login', { email: user.email, password: PASSWORD }),
    );
    await send(agent, 'post', '/api/auth/mfa/email-otp/request');
    const code = codeFromMail(lastMailTo(user.email, 'email_otp').text);
    const before = await env.db.notification.count({ where: { type: 'auth.mfa_recovered' } });
    expect((await send(agent, 'post', '/api/auth/mfa/recovery', { code })).status).toBe(200);
    expect(await env.db.notification.count({ where: { type: 'auth.mfa_recovered' } })).toBe(before);
  });
});

describe('audit integrity after the F3 flows', () => {
  it('the hash chain still verifies', async () => {
    const result = await verifyAuditChain(env.db);
    expect(result.valid).toBe(true);
  });
});
