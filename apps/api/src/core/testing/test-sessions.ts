// Internal test sessions (F2, §23.5: "back-end phases run integration tests with internal test
// sessions" before F3 exists). Creates a sessions row directly and returns the cookie to send.
//
// NOT exposed publicly: this is a library for test code only. No HTTP route uses it, the API
// never imports it (a unit test enforces that), and it refuses to run when NODE_ENV=production.
// It is not session issuance: login, MFA and re-authentication flows are F3.
import { randomBytes } from 'node:crypto';

import { hashSessionToken, SESSION_COOKIE } from '../auth/session.js';
import type { Db } from '../db/client.js';

export interface TestSessionOptions {
  readonly userId: string;
  /** Default true: an MFA-complete session, as every normal route requires. */
  readonly mfa?: boolean;
  /** Re-authenticated at this time (for step-up routes). Default: never. */
  readonly reauthAt?: Date | null;
  /** Last activity (to test the inactivity limit). Default: now. */
  readonly lastActivityAt?: Date;
  /** Absolute expiry. Default: now + 8 hours (CFG-09 default). */
  readonly expiresAt?: Date;
  readonly revokedAt?: Date | null;
  readonly now?: Date;
}

export interface TestSession {
  readonly sessionId: string;
  readonly token: string;
  /** Value for a `Cookie` request header. */
  readonly cookie: string;
}

export const createTestSession = async (
  db: Db,
  options: TestSessionOptions,
): Promise<TestSession> => {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('Test sessions are disabled in production');
  }
  const now = options.now ?? new Date();
  const token = randomBytes(32).toString('base64url');
  const session = await db.session.create({
    data: {
      userId: options.userId,
      tokenHash: hashSessionToken(token),
      mfaVerifiedAt: (options.mfa ?? true) ? now : null,
      lastActivityAt: options.lastActivityAt ?? now,
      lastReauthAt: options.reauthAt ?? null,
      expiresAt: options.expiresAt ?? new Date(now.getTime() + 8 * 3_600_000),
      revokedAt: options.revokedAt ?? null,
      createdAt: now,
    },
  });
  return { sessionId: session.id, token, cookie: `${SESSION_COOKIE}=${token}` };
};
