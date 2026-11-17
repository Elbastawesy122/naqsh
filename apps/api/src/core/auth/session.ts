// Session reading (F2, §8.1 layer 1, §14.2, D-40, ND-12, CFG-09). F2 only READS sessions and
// refreshes their activity; issuing, MFA, re-authentication and revocation flows are F3.
//
// Contract shared with F3: the browser holds the raw token in the `naqsh_session` cookie
// (HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, §14.4); the database stores only
// sessions.token_hash = hex SHA-256 of the raw token. The raw token is never logged or stored.
import { createHash } from 'node:crypto';

import type { Role } from '@naqsh/contracts';
import type { Request } from 'express';

import type { Db } from '../db/client.js';

export const SESSION_COOKIE = 'naqsh_session';

export interface AuthSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  /** MFA completed for this session (§8.1 layer 1). */
  readonly mfaVerified: boolean;
  readonly lastReauthAt: Date | null;
  readonly expiresAt: Date;
}

export interface SessionTimeouts {
  /** CFG-09: inactivity limit. */
  readonly idleMinutes: number;
  /** CFG-09: re-authentication window for step-up operations (§14.3, ND-11). */
  readonly reauthMinutes: number;
}

export const hashSessionToken = (token: string): string =>
  createHash('sha256').update(token, 'utf8').digest('hex');

/** Reads one cookie from the Cookie header (no cookie-parser dependency needed for this). */
export const readCookie = (req: Request, name: string): string | undefined => {
  const header = req.get('cookie');
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  return undefined;
};

/** Tokens are long random strings; anything else is rejected without a database lookup. */
const PLAUSIBLE_TOKEN = /^[A-Za-z0-9_-]{32,512}$/;

/**
 * Loads a valid session for `token` and refreshes its activity (sliding inactivity window).
 * Returns undefined when the session is unknown, revoked, past its absolute expiry, idle for
 * longer than CFG-09 allows, or its user is not ACTIVE. MFA is reported, not required here:
 * the route guard decides (pre-MFA routes accept a session that hasn't completed MFA).
 */
export const loadSession = async (
  db: Db,
  token: string | undefined,
  timeouts: SessionTimeouts,
  now: Date,
): Promise<AuthSession | undefined> => {
  if (!token || !PLAUSIBLE_TOKEN.test(token)) return undefined;
  return loadSessionWhere(db, { tokenHash: hashSessionToken(token) }, timeouts, now);
};

/**
 * The same checks and sliding window for a session identified by id: used by the §14.4 direct
 * upload path, whose single-use token is bound to the session that requested it (no cookie there).
 */
export const loadSessionById = (
  db: Db,
  sessionId: string,
  timeouts: SessionTimeouts,
  now: Date,
): Promise<AuthSession | undefined> => loadSessionWhere(db, { id: sessionId }, timeouts, now);

const loadSessionWhere = async (
  db: Db,
  where: { tokenHash: string } | { id: string },
  timeouts: SessionTimeouts,
  now: Date,
): Promise<AuthSession | undefined> => {
  const session = await db.session.findUnique({
    where,
    include: { user: { select: { status: true, roles: { select: { role: true } } } } },
  });
  if (!session) return undefined;
  const idleLimit = new Date(now.getTime() - timeouts.idleMinutes * 60_000);
  if (
    session.revokedAt !== null ||
    session.expiresAt <= now ||
    session.lastActivityAt <= idleLimit ||
    session.user.status !== 'ACTIVE'
  ) {
    return undefined;
  }

  // Sliding window: conditional, so a session revoked or expired meanwhile is not revived.
  const touched = await db.session.updateMany({
    where: {
      id: session.id,
      revokedAt: null,
      expiresAt: { gt: now },
      lastActivityAt: { gt: idleLimit },
    },
    data: { lastActivityAt: now },
  });
  if (touched.count !== 1) return undefined;

  return {
    sessionId: session.id,
    userId: session.userId,
    roles: session.user.roles.map((row) => row.role),
    mfaVerified: session.mfaVerifiedAt !== null,
    lastReauthAt: session.lastReauthAt,
    expiresAt: session.expiresAt,
  };
};

/** Step-up check (§14.3): a fresh MFA re-authentication within the CFG-09 window. */
export const hasFreshReauth = (session: AuthSession, reauthMinutes: number, now: Date): boolean =>
  session.lastReauthAt !== null &&
  session.lastReauthAt.getTime() <= now.getTime() &&
  now.getTime() - session.lastReauthAt.getTime() <= reauthMinutes * 60_000;
