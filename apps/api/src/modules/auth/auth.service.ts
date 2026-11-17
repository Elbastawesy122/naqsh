// Authentication and MFA (F3, §14.2, §14.3, D-39, D-40, D-41, D-49, ND-11, ND-12, ND-13, ND-21).
//
// Session model (shared with F2's reader, core/auth/session.ts):
//   - Password step → a PRE-MFA session (mfa_verified_at NULL) that lives CFG-10 minutes and only
//     opens the MFA endpoints.
//   - MFA step → the pre-MFA session is revoked and a NEW full session is issued (new token, new
//     id, so a new CSRF token): mfa_verified_at = last_reauth_at = now, absolute expiry CFG-09 hours.
//   - Inactivity (CFG-09) is enforced by the reader on every request.
// Login attempts go to auth_events (never an IP address, D-42). Account changes that matter for
// security (invitation accepted, MFA enrolled or recovered, password reset) are audited.
import { randomBytes } from 'node:crypto';

import { PERMISSIONS, type Role, Role as RoleSchema } from '@naqsh/contracts';

import {
  AppError,
  type AuthSession,
  type Config,
  csrfTokenFor,
  type Db,
  getSettings,
  hashSessionToken,
  type Logger,
  type Tx,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import {
  hashPassword,
  needsRehash,
  passwordProblem,
  verifyAgainstDummy,
  verifyPassword,
} from './crypto/password.js';
import {
  hashOtp,
  newOpaqueToken,
  newOtpCode,
  otpMatches,
  type SecretBox,
  sha256Hex,
} from './crypto/secrets.js';
import { generateTotpSecret, otpauthUri, verifyTotp } from './crypto/totp.js';
import { type Mailer, templates } from './mail.js';
import type { AuthRateLimiter } from './rate-limit.js';

export interface AuthServiceDeps {
  readonly db: Db;
  readonly config: Config;
  readonly logger: Logger;
  readonly mailer: Mailer;
  readonly limiter: AuthRateLimiter;
  readonly secretBox: SecretBox;
}

export interface IssuedSession {
  readonly token: string;
  readonly sessionId: string;
  readonly expiresAt: Date;
}

export interface MeView {
  user: { id: string; email: string; fullName: string; roles: Role[] };
  csrfToken: string;
  session: { expiresAt: string; reauthValidUntil: string | null };
}

const PASSWORD_MESSAGES = {
  too_short: 'كلمة المرور يجب ألا تقل عن 12 حرفًا.',
  too_long: 'كلمة المرور طويلة جدًا.',
  common: 'كلمة المرور شائعة أو سهلة التخمين. اختر كلمة مرور أخرى.',
  contains_email: 'كلمة المرور يجب ألا تحتوي على اسم البريد.',
} as const;

const INVALID_CREDENTIALS = 'البريد أو كلمة المرور غير صحيحة.';
const INVALID_CODE = 'الرمز غير صحيح أو منتهي الصلاحية.';

/** Roles that hold financial authority in the reviewed catalog (ND-13 notice to SM). */
export const FINANCIAL_ROLES: ReadonlySet<Role> = new Set(
  Object.values(PERMISSIONS)
    .filter((permission) => permission.financial)
    .flatMap((permission) => Object.keys(permission.grants) as Role[]),
);

const otpSettings = (deps: AuthServiceDeps) =>
  getSettings(deps.db, ['CFG-10.otp_validity_minutes', 'CFG-10.otp_max_attempts'], deps.logger);

const sessionSettings = (deps: AuthServiceDeps) =>
  getSettings(
    deps.db,
    [
      'CFG-09.absolute_session_hours',
      'CFG-09.reauth_window_minutes',
      'CFG-10.otp_validity_minutes',
    ],
    deps.logger,
  );

const recordAuthEvent = (
  db: Db | Tx,
  event: { userId: string | null; email: string; success: boolean; reason: string; now: Date },
) =>
  db.authEvent.create({
    data: {
      userId: event.userId,
      emailAttempted: event.email.slice(0, 254),
      success: event.success,
      reason: event.reason,
      occurredAt: event.now,
    },
  });

const newSessionToken = () => randomBytes(32).toString('base64url');

const assertPassword = (password: string, email: string) => {
  const problem = passwordProblem(password, email);
  if (problem) {
    throw new AppError('VALIDATION_FAILED', undefined, [
      { path: 'password', message: PASSWORD_MESSAGES[problem] },
    ]);
  }
};

const appLink = (config: Config, path: string, token: string) =>
  `${config.APP_ORIGINS[0] ?? ''}${path}#token=${encodeURIComponent(token)}`;

// ------------------------------------------------------------------------------------------------
// Session issuance
// ------------------------------------------------------------------------------------------------

const createSession = async (
  tx: Db | Tx,
  input: { userId: string; mfa: boolean; expiresAt: Date; now: Date },
): Promise<IssuedSession> => {
  const token = newSessionToken();
  const session = await tx.session.create({
    data: {
      userId: input.userId,
      tokenHash: hashSessionToken(token),
      mfaVerifiedAt: input.mfa ? input.now : null,
      lastReauthAt: input.mfa ? input.now : null,
      lastActivityAt: input.now,
      expiresAt: input.expiresAt,
      createdAt: input.now,
    },
  });
  return { token, sessionId: session.id, expiresAt: session.expiresAt };
};

/** Revokes every live session of a user, optionally keeping one (D-41, ND-13, A1 disable). */
export const revokeUserSessions = async (
  tx: Db | Tx,
  userId: string,
  now: Date,
  exceptSessionId?: string,
): Promise<number> => {
  const result = await tx.session.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
    },
    data: { revokedAt: now },
  });
  return result.count;
};

/** Replaces the pre-MFA session with a full one (session fixation defence). */
const completeMfa = async (
  deps: AuthServiceDeps,
  preSession: AuthSession,
  method: 'mfa_totp' | 'mfa_email_otp' | 'mfa_enrolled',
  now: Date,
): Promise<IssuedSession> => {
  const settings = await sessionSettings(deps);
  return withTransaction(deps.db, async (tx) => {
    const revoked = await tx.session.updateMany({
      where: { id: preSession.sessionId, revokedAt: null, mfaVerifiedAt: null },
      data: { revokedAt: now },
    });
    if (revoked.count !== 1) throw new AppError('UNAUTHENTICATED');
    const user = await tx.user.findUniqueOrThrow({ where: { id: preSession.userId } });
    await recordAuthEvent(tx, {
      userId: user.id,
      email: user.email,
      success: true,
      reason: method,
      now,
    });
    return createSession(tx, {
      userId: user.id,
      mfa: true,
      expiresAt: new Date(now.getTime() + settings['CFG-09.absolute_session_hours'] * 3_600_000),
      now,
    });
  });
};

// ------------------------------------------------------------------------------------------------
// Me
// ------------------------------------------------------------------------------------------------

export const describeSession = async (
  deps: AuthServiceDeps,
  session: { sessionId: string; userId: string; expiresAt: Date; lastReauthAt: Date | null },
  now: Date,
): Promise<MeView> => {
  const settings = await sessionSettings(deps);
  const user = await deps.db.user.findUniqueOrThrow({
    where: { id: session.userId },
    include: { roles: { select: { role: true } } },
  });
  const reauthUntil =
    session.lastReauthAt === null
      ? null
      : new Date(
          session.lastReauthAt.getTime() + settings['CFG-09.reauth_window_minutes'] * 60_000,
        );
  return {
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      roles: user.roles.map((row) => row.role),
    },
    csrfToken: csrfTokenFor(deps.config.AUTH_SECRET, session.sessionId),
    session: {
      expiresAt: session.expiresAt.toISOString(),
      reauthValidUntil: reauthUntil && reauthUntil > now ? reauthUntil.toISOString() : null,
    },
  };
};

// ------------------------------------------------------------------------------------------------
// Password step
// ------------------------------------------------------------------------------------------------

export const login = async (
  deps: AuthServiceDeps,
  input: { email: string; password: string; client: string },
  now: Date,
): Promise<{ session: IssuedSession; totpEnrolled: boolean }> => {
  deps.limiter.hit('login', { email: input.email, client: input.client }, now);
  const user = await deps.db.user.findUnique({ where: { email: input.email } });

  const fail = async (reason: string): Promise<never> => {
    await recordAuthEvent(deps.db, {
      userId: user?.id ?? null,
      email: input.email,
      success: false,
      reason,
      now,
    });
    throw new AppError('UNAUTHENTICATED', INVALID_CREDENTIALS);
  };

  if (!user?.passwordHash) {
    await verifyAgainstDummy(input.password);
    return fail(user ? 'no_password' : 'unknown_email');
  }
  const passwordOk = await verifyPassword(input.password, user.passwordHash);
  if (!passwordOk) return fail('bad_password');
  if (user.status !== 'ACTIVE') return fail(`user_${user.status.toLowerCase()}`);

  const settings = await otpSettings(deps);
  const rehash = needsRehash(user.passwordHash) ? await hashPassword(input.password) : undefined;
  const session = await withTransaction(deps.db, async (tx) => {
    if (rehash) await tx.user.update({ where: { id: user.id }, data: { passwordHash: rehash } });
    await recordAuthEvent(tx, {
      userId: user.id,
      email: user.email,
      success: true,
      reason: 'password_ok',
      now,
    });
    return createSession(tx, {
      userId: user.id,
      mfa: false,
      expiresAt: new Date(now.getTime() + settings['CFG-10.otp_validity_minutes'] * 60_000),
      now,
    });
  });
  return { session, totpEnrolled: user.mfaEnabled && user.totpSecretEnc !== null };
};

// ------------------------------------------------------------------------------------------------
// TOTP
// ------------------------------------------------------------------------------------------------

/** Verifies an authenticator code for an enrolled user, with replay protection. */
const checkTotp = async (
  deps: AuthServiceDeps,
  userId: string,
  code: string,
  now: Date,
  options: { requireEnabled: boolean },
): Promise<boolean> => {
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: userId } });
  if (!user.totpSecretEnc || user.mfaEnabled !== options.requireEnabled) {
    throw new AppError('STATE_CONFLICT');
  }
  const counter = verifyTotp(deps.secretBox.open(user.totpSecretEnc), code, now);
  if (counter === undefined) return false;
  // Conditional update: a code (or an older one) already used is refused, even concurrently.
  const updated = await deps.db.user.updateMany({
    where: {
      id: userId,
      OR: [{ totpLastCounter: null }, { totpLastCounter: { lt: BigInt(counter) } }],
    },
    data: { totpLastCounter: BigInt(counter) },
  });
  return updated.count === 1;
};

/** CFG-10 attempt cap for codes entered on one pre-MFA session (or one re-auth window). */
const assertAttemptsLeft = async (
  deps: AuthServiceDeps,
  session: AuthSession,
  reasons: readonly string[],
  now: Date,
) => {
  const settings = await otpSettings(deps);
  const since = new Date(now.getTime() - settings['CFG-10.otp_validity_minutes'] * 60_000);
  const failures = await deps.db.authEvent.count({
    where: {
      userId: session.userId,
      success: false,
      reason: { in: [...reasons] },
      occurredAt: { gte: since },
    },
  });
  if (failures >= settings['CFG-10.otp_max_attempts']) {
    if (!session.mfaVerified) {
      await deps.db.session.updateMany({
        where: { id: session.sessionId, revokedAt: null },
        data: { revokedAt: now },
      });
    }
    throw new AppError('RATE_LIMITED');
  }
};

const userEmail = async (deps: AuthServiceDeps, userId: string) =>
  (await deps.db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email;

export const verifyLoginTotp = async (
  deps: AuthServiceDeps,
  session: AuthSession,
  code: string,
  client: string,
  now: Date,
): Promise<IssuedSession> => {
  deps.limiter.hit('mfa', { email: session.userId, client }, now);
  await assertAttemptsLeft(deps, session, ['totp_invalid'], now);
  if (!(await checkTotp(deps, session.userId, code, now, { requireEnabled: true }))) {
    await recordAuthEvent(deps.db, {
      userId: session.userId,
      email: await userEmail(deps, session.userId),
      success: false,
      reason: 'totp_invalid',
      now,
    });
    throw new AppError('VALIDATION_FAILED', INVALID_CODE, [
      { path: 'code', message: INVALID_CODE },
    ]);
  }
  return completeMfa(deps, session, 'mfa_totp', now);
};

export const startTotpEnrollment = async (
  deps: AuthServiceDeps,
  session: AuthSession,
): Promise<{ otpauthUri: string }> => {
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: session.userId } });
  // An enrolled user can't replace the authenticator with only a password: that is MFA recovery.
  if (user.mfaEnabled) throw new AppError('STATE_CONFLICT');
  const secret = generateTotpSecret();
  await deps.db.user.update({
    where: { id: user.id },
    data: { totpSecretEnc: deps.secretBox.seal(secret), totpLastCounter: null },
  });
  return { otpauthUri: otpauthUri(secret, user.email) };
};

export const confirmTotpEnrollment = async (
  deps: AuthServiceDeps,
  session: AuthSession,
  code: string,
  client: string,
  correlationId: string,
  now: Date,
): Promise<IssuedSession> => {
  deps.limiter.hit('mfa', { email: session.userId, client }, now);
  await assertAttemptsLeft(deps, session, ['totp_enroll_invalid'], now);
  if (!(await checkTotp(deps, session.userId, code, now, { requireEnabled: false }))) {
    await recordAuthEvent(deps.db, {
      userId: session.userId,
      email: await userEmail(deps, session.userId),
      success: false,
      reason: 'totp_enroll_invalid',
      now,
    });
    throw new AppError('VALIDATION_FAILED', INVALID_CODE, [
      { path: 'code', message: INVALID_CODE },
    ]);
  }
  await withTransaction(deps.db, async (tx) => {
    const updated = await tx.user.updateMany({
      where: { id: session.userId, mfaEnabled: false },
      data: { mfaEnabled: true },
    });
    if (updated.count !== 1) throw new AppError('STATE_CONFLICT');
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: session.userId },
      action: 'user.mfa_enrolled',
      entityType: 'user',
      entityId: session.userId,
      changes: { method: 'TOTP' },
      correlationId,
      occurredAt: now,
    });
  });
  return completeMfa(deps, session, 'mfa_enrolled', now);
};

// ------------------------------------------------------------------------------------------------
// Email OTP (fallback, D-39) and MFA recovery (ND-13)
// ------------------------------------------------------------------------------------------------

export const requestEmailOtp = async (
  deps: AuthServiceDeps,
  session: AuthSession,
  client: string,
  now: Date,
): Promise<void> => {
  deps.limiter.hit('email_otp', { email: session.userId, client }, now);
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: session.userId } });
  // Fallback only for an enrolled user (TOTP is mandatory; enrollment never uses email, D-39).
  if (!user.mfaEnabled) throw new AppError('STATE_CONFLICT');
  const settings = await otpSettings(deps);
  const code = newOtpCode();
  await withTransaction(deps.db, async (tx) => {
    // One live code at a time: older unused codes expire now.
    await tx.oneTimeToken.updateMany({
      where: { userId: user.id, purpose: 'EMAIL_OTP', usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    await tx.oneTimeToken.create({
      data: {
        userId: user.id,
        purpose: 'EMAIL_OTP',
        tokenHash: hashOtp(deps.config.AUTH_SECRET, 'EMAIL_OTP', user.id, code),
        expiresAt: new Date(now.getTime() + settings['CFG-10.otp_validity_minutes'] * 60_000),
        createdAt: now,
      },
    });
  });
  await deps.mailer.send(
    templates.emailOtp(user.email, code, settings['CFG-10.otp_validity_minutes']),
  );
};

/** Consumes the live email OTP if `code` matches; counts failures against CFG-10. */
const consumeEmailOtp = async (
  deps: AuthServiceDeps,
  userId: string,
  code: string,
  now: Date,
): Promise<boolean> => {
  const settings = await otpSettings(deps);
  const token = await deps.db.oneTimeToken.findFirst({
    where: { userId, purpose: 'EMAIL_OTP', usedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' },
  });
  if (!token || token.attempts >= settings['CFG-10.otp_max_attempts']) return false;
  if (!otpMatches(deps.config.AUTH_SECRET, 'EMAIL_OTP', userId, code, token.tokenHash)) {
    const attempts = token.attempts + 1;
    await deps.db.oneTimeToken.update({
      where: { id: token.id },
      data: {
        attempts,
        ...(attempts >= settings['CFG-10.otp_max_attempts'] ? { expiresAt: now } : {}),
      },
    });
    return false;
  }
  const used = await deps.db.oneTimeToken.updateMany({
    where: { id: token.id, usedAt: null },
    data: { usedAt: now },
  });
  return used.count === 1;
};

export const verifyLoginEmailOtp = async (
  deps: AuthServiceDeps,
  session: AuthSession,
  code: string,
  client: string,
  now: Date,
): Promise<IssuedSession> => {
  deps.limiter.hit('mfa', { email: session.userId, client }, now);
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: session.userId } });
  if (!user.mfaEnabled) throw new AppError('STATE_CONFLICT');
  if (!(await consumeEmailOtp(deps, user.id, code, now))) {
    await recordAuthEvent(deps.db, {
      userId: user.id,
      email: user.email,
      success: false,
      reason: 'email_otp_invalid',
      now,
    });
    throw new AppError('VALIDATION_FAILED', INVALID_CODE, [
      { path: 'code', message: INVALID_CODE },
    ]);
  }
  return completeMfa(deps, session, 'mfa_email_otp', now);
};

/**
 * MFA recovery (ND-13): proven by an email OTP, then a new authenticator must be set up. Every
 * other session is revoked at once (D-41); the user is notified, and Senior Management too when
 * the user holds a financial role (notice only, no approval).
 */
export const recoverMfa = async (
  deps: AuthServiceDeps,
  session: AuthSession,
  code: string,
  client: string,
  correlationId: string,
  now: Date,
): Promise<{ otpauthUri: string }> => {
  deps.limiter.hit('mfa', { email: session.userId, client }, now);
  const user = await deps.db.user.findUniqueOrThrow({
    where: { id: session.userId },
    include: { roles: { select: { role: true } } },
  });
  if (!user.mfaEnabled) throw new AppError('STATE_CONFLICT');
  if (!(await consumeEmailOtp(deps, user.id, code, now))) {
    await recordAuthEvent(deps.db, {
      userId: user.id,
      email: user.email,
      success: false,
      reason: 'recovery_otp_invalid',
      now,
    });
    throw new AppError('VALIDATION_FAILED', INVALID_CODE, [
      { path: 'code', message: INVALID_CODE },
    ]);
  }

  const secret = generateTotpSecret();
  const financial = user.roles.some((row) => FINANCIAL_ROLES.has(row.role));
  const managers = await withTransaction(deps.db, async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        totpSecretEnc: deps.secretBox.seal(secret),
        mfaEnabled: false,
        totpLastCounter: null,
      },
    });
    const revoked = await revokeUserSessions(tx, user.id, now, session.sessionId);
    await recordAuthEvent(tx, {
      userId: user.id,
      email: user.email,
      success: true,
      reason: 'mfa_recovered',
      now,
    });
    const recipients = financial
      ? await tx.user.findMany({
          where: {
            status: 'ACTIVE',
            roles: { some: { role: 'SENIOR_MANAGEMENT' } },
            id: { not: user.id },
          },
          select: { id: true, email: true },
        })
      : [];
    if (recipients.length > 0) {
      await tx.notification.createMany({
        data: recipients.map((recipient) => ({
          userId: recipient.id,
          type: 'auth.mfa_recovered',
          title: `استعاد ${user.fullName} (دور مالي) المصادقة الثنائية عبر البريد`,
          priority: 'NORMAL' as const,
          createdAt: now,
        })),
      });
    }
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: user.id },
      action: 'user.mfa_recovered',
      entityType: 'user',
      entityId: user.id,
      changes: {
        sessionsRevoked: revoked,
        financialRole: financial,
        managementNotified: recipients.length,
      },
      correlationId,
      occurredAt: now,
    });
    return recipients;
  });

  await deps.mailer.send(templates.mfaRecovered(user.email));
  for (const manager of managers) {
    await deps.mailer.send(templates.mfaRecoveredForManagement(manager.email, user.fullName));
  }
  return { otpauthUri: otpauthUri(secret, user.email) };
};

// ------------------------------------------------------------------------------------------------
// Step-up (§14.3, ND-11)
// ------------------------------------------------------------------------------------------------

export const reauthenticate = async (
  deps: AuthServiceDeps,
  session: AuthSession,
  code: string,
  client: string,
  now: Date,
): Promise<void> => {
  deps.limiter.hit('reauth', { email: session.userId, client }, now);
  await assertAttemptsLeft(deps, session, ['reauth_invalid'], now);
  const ok = await checkTotp(deps, session.userId, code, now, { requireEnabled: true });
  const email = await userEmail(deps, session.userId);
  await recordAuthEvent(deps.db, {
    userId: session.userId,
    email,
    success: ok,
    reason: ok ? 'reauth_ok' : 'reauth_invalid',
    now,
  });
  if (!ok)
    throw new AppError('VALIDATION_FAILED', INVALID_CODE, [
      { path: 'code', message: INVALID_CODE },
    ]);
  const updated = await deps.db.session.updateMany({
    where: { id: session.sessionId, revokedAt: null },
    data: { lastReauthAt: now },
  });
  if (updated.count !== 1) throw new AppError('UNAUTHENTICATED');
};

export const logout = async (
  deps: AuthServiceDeps,
  session: AuthSession,
  now: Date,
): Promise<void> => {
  await deps.db.session.updateMany({
    where: { id: session.sessionId, revokedAt: null },
    data: { revokedAt: now },
  });
};

// ------------------------------------------------------------------------------------------------
// Invitations (§14.2 account creation; ND-21 admin-assisted reset)
// ------------------------------------------------------------------------------------------------

/**
 * Issues a one-time invitation link (previous unused ones expire). Used by the first-admin command
 * and by A1 (invite, admin-assisted reset). Returns the raw link: the caller sends or shows it once.
 */
export const issueInvitation = async (
  tx: Tx,
  config: Config,
  userId: string,
  now: Date,
): Promise<{ link: string; expiresAt: Date }> => {
  await tx.oneTimeToken.updateMany({
    where: { userId, purpose: 'INVITE', usedAt: null, expiresAt: { gt: now } },
    data: { expiresAt: now },
  });
  const token = newOpaqueToken();
  const expiresAt = new Date(now.getTime() + config.INVITATION_TTL_HOURS * 3_600_000);
  await tx.oneTimeToken.create({
    data: { userId, purpose: 'INVITE', tokenHash: sha256Hex(token), expiresAt, createdAt: now },
  });
  return { link: appLink(config, '/invite', token), expiresAt };
};

/** Consumes a live one-time token of `purpose`, or throws the same error for every failure. */
const consumeLinkToken = async (tx: Tx, purpose: 'INVITE' | 'RESET', token: string, now: Date) => {
  const row = await tx.oneTimeToken.findUnique({ where: { tokenHash: sha256Hex(token) } });
  const invalid = new AppError('VALIDATION_FAILED', 'الرابط غير صالح أو منتهي الصلاحية.', [
    { path: 'token', message: 'الرابط غير صالح أو منتهي الصلاحية.' },
  ]);
  if (row?.purpose !== purpose || row.usedAt !== null || row.expiresAt <= now) throw invalid;
  const used = await tx.oneTimeToken.updateMany({
    where: { id: row.id, usedAt: null },
    data: { usedAt: now },
  });
  if (used.count !== 1) throw invalid;
  return row;
};

/**
 * Sets the password from an invitation. The account becomes ACTIVE without MFA: the user must
 * enroll an authenticator on first sign-in before any other access. Accepting a re-issued
 * invitation (ND-21 admin-assisted reset) also clears the old authenticator and revokes sessions.
 */
export const acceptInvitation = async (
  deps: AuthServiceDeps,
  input: { token: string; password: string; client: string },
  correlationId: string,
  now: Date,
): Promise<void> => {
  deps.limiter.hit('link_token', { client: input.client }, now);
  const passwordHash = await hashPassword(input.password);
  await withTransaction(deps.db, async (tx) => {
    const token = await consumeLinkToken(tx, 'INVITE', input.token, now);
    const user = await tx.user.findUniqueOrThrow({ where: { id: token.userId } });
    if (user.status === 'DISABLED')
      throw new AppError('VALIDATION_FAILED', 'الرابط غير صالح أو منتهي الصلاحية.');
    assertPassword(input.password, user.email);
    await tx.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        status: 'ACTIVE',
        mfaEnabled: false,
        totpSecretEnc: null,
        totpLastCounter: null,
      },
    });
    const revoked = await revokeUserSessions(tx, user.id, now);
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: user.id },
      action: 'user.invitation_accepted',
      entityType: 'user',
      entityId: user.id,
      changes: { previousStatus: user.status, mfaReset: user.mfaEnabled, sessionsRevoked: revoked },
      correlationId,
      occurredAt: now,
    });
  });
};

// ------------------------------------------------------------------------------------------------
// Password reset (D-41, D-49)
// ------------------------------------------------------------------------------------------------

/** Always resolves the same way, whether or not the email exists (§14.2). */
export const forgotPassword = async (
  deps: AuthServiceDeps,
  input: { email: string; client: string },
  now: Date,
): Promise<void> => {
  deps.limiter.hit('forgot', { email: input.email, client: input.client }, now);
  const user = await deps.db.user.findUnique({ where: { email: input.email } });
  if (user?.status !== 'ACTIVE' || !user.passwordHash) return;
  const token = newOpaqueToken();
  await withTransaction(deps.db, async (tx) => {
    await tx.oneTimeToken.updateMany({
      where: { userId: user.id, purpose: 'RESET', usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    await tx.oneTimeToken.create({
      data: {
        userId: user.id,
        purpose: 'RESET',
        tokenHash: sha256Hex(token),
        expiresAt: new Date(now.getTime() + deps.config.RESET_TTL_MINUTES * 60_000),
        createdAt: now,
      },
    });
  });
  await deps.mailer.send(
    templates.passwordReset(
      user.email,
      appLink(deps.config, '/reset-password', token),
      deps.config.RESET_TTL_MINUTES,
    ),
  );
};

export const resetPassword = async (
  deps: AuthServiceDeps,
  input: { token: string; password: string; client: string },
  correlationId: string,
  now: Date,
): Promise<void> => {
  deps.limiter.hit('link_token', { client: input.client }, now);
  const passwordHash = await hashPassword(input.password);
  const email = await withTransaction(deps.db, async (tx) => {
    const token = await consumeLinkToken(tx, 'RESET', input.token, now);
    const user = await tx.user.findUniqueOrThrow({ where: { id: token.userId } });
    if (user.status !== 'ACTIVE')
      throw new AppError('VALIDATION_FAILED', 'الرابط غير صالح أو منتهي الصلاحية.');
    assertPassword(input.password, user.email);
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
    const revoked = await revokeUserSessions(tx, user.id, now);
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: user.id },
      action: 'user.password_reset',
      entityType: 'user',
      entityId: user.id,
      changes: { sessionsRevoked: revoked },
      correlationId,
      occurredAt: now,
    });
    return user.email;
  });
  await deps.mailer.send(templates.passwordChanged(email));
};

// ------------------------------------------------------------------------------------------------
// First admin (§14.1 "no default users; the first Admin by a one-time command that sends an invite")
// ------------------------------------------------------------------------------------------------

// ------------------------------------------------------------------------------------------------
// Demo self-registration (owner decision 2026-11-17; DEMO_OPEN_SIGNUP only)
// ------------------------------------------------------------------------------------------------

/** Roles selectable at demo signup: DEMO_SIGNUP_ROLES filtered to real roles, or every role. */
export const demoSignupRoles = (config: Config): Role[] => {
  const all: Role[] = [...RoleSchema.options];
  const chosen = config.DEMO_SIGNUP_ROLES.filter((r): r is Role => (all as string[]).includes(r));
  return chosen.length > 0 ? chosen : all;
};

/**
 * Creates an ACTIVE account with the chosen role (the role's real permissions apply at once). The
 * password follows the normal rules and is hashed as always; the user enrolls an authenticator at
 * first sign-in, exactly like an accepted invitation. Audited as user.self_registered (with the
 * role) so every demo role assignment is traceable. Refused (404) unless DEMO_OPEN_SIGNUP=true.
 */
export const demoSignup = async (
  deps: AuthServiceDeps,
  input: { fullName: string; email: string; password: string; role: Role; client: string },
  correlationId: string,
  now: Date,
): Promise<{ userId: string; role: Role }> => {
  if (!deps.config.DEMO_OPEN_SIGNUP) throw new AppError('NOT_FOUND');
  deps.limiter.hit('signup', { email: input.email, client: input.client }, now);
  if (!demoSignupRoles(deps.config).includes(input.role)) {
    throw new AppError('VALIDATION_FAILED', undefined, [
      { path: 'role', message: 'هذا الدور غير متاح للتسجيل.' },
    ]);
  }
  assertPassword(input.password, input.email);
  const passwordHash = await hashPassword(input.password);
  return withTransaction(deps.db, async (tx) => {
    const existing = await tx.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existing) {
      throw new AppError('STATE_CONFLICT', 'Email already registered.', [
        { path: 'email', message: 'هذا البريد مسجّل مسبقًا. سجّل الدخول بدلًا من ذلك.' },
      ]);
    }
    const user = await tx.user.create({
      data: {
        email: input.email,
        fullName: input.fullName,
        status: 'ACTIVE',
        passwordHash,
        mfaEnabled: false,
        roles: { create: [{ role: input.role }] },
        createdAt: now,
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: user.id },
      action: 'user.self_registered',
      entityType: 'user',
      entityId: user.id,
      changes: { roles: [input.role], demoOpenSignup: true },
      correlationId,
      occurredAt: now,
    });
    return { userId: user.id, role: input.role };
  });
};

export const createFirstAdmin = async (
  deps: Pick<AuthServiceDeps, 'db' | 'config'>,
  input: { email: string; fullName: string },
  correlationId: string,
  now: Date,
): Promise<{ userId: string; link: string; expiresAt: Date }> =>
  withTransaction(deps.db, async (tx) => {
    // Serialize concurrent runs, then refuse if any admin (or any account at all) exists.
    await tx.$executeRaw`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`;
    const existing = await tx.user.count();
    if (existing > 0) {
      throw new Error('Refusing to create a first admin: the users table is not empty.');
    }
    const user = await tx.user.create({
      data: {
        email: input.email.toLowerCase(),
        fullName: input.fullName,
        status: 'INVITED',
        roles: { create: [{ role: 'ADMIN' }] },
        createdAt: now,
      },
    });
    const invitation = await issueInvitation(tx, deps.config, user.id, now);
    await writeAudit(tx, {
      actor: { type: 'SYSTEM' },
      action: 'user.first_admin_created',
      entityType: 'user',
      entityId: user.id,
      changes: { roles: ['ADMIN'], invitationExpiresAt: invitation.expiresAt.toISOString() },
      correlationId,
      occurredAt: now,
    });
    return { userId: user.id, ...invitation };
  });
