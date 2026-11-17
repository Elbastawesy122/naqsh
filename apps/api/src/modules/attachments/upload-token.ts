// §14.4 upload fallback tokens (T-05: Vercel Hobby refuses proxied bodies above ~4.5 MB, so 5 MB
// uploads go straight to the Railway origin). A token authorizes ONE upload (to a request) or ONE
// replace (of an attachment) for the session that asked for it:
//
//   base64url(JSON{v, sid, uid, op, target, nonce, exp}) "." base64url(HMAC-SHA256)
//
// - Key: derived from AUTH_SECRET with a domain label, so it can't be confused with CSRF tokens.
// - Lifetime 5 minutes; single use (nonce remembered until expiry; the API runs one replica).
// - It carries no authority of its own: the direct endpoint re-loads the bound session from the
//   database and runs the normal B2 checks with it, so a revoked or idle session can't upload.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { AppError } from '../../core/index.js';

export const UPLOAD_TOKEN_TTL_MS = 5 * 60_000;
export const UPLOAD_TOKEN_HEADER = 'x-upload-token';

export type UploadOperation = 'upload' | 'replace';
export interface UploadTokenClaims {
  readonly sid: string;
  readonly uid: string;
  readonly op: UploadOperation;
  /** requestNo for `upload`, attachment id for `replace`. */
  readonly target: string;
}
const Payload = z.strictObject({
  v: z.literal(1),
  sid: z.uuid(),
  uid: z.uuid(),
  op: z.enum(['upload', 'replace']),
  target: z.string().min(1).max(100),
  nonce: z.string().min(16).max(64),
  exp: z.number().int(),
});
type Payload = z.infer<typeof Payload>;

const keyOf = (authSecret: string) =>
  createHmac('sha256', authSecret).update('naqsh/upload-token/v1').digest();
const sign = (authSecret: string, body: string) =>
  createHmac('sha256', keyOf(authSecret)).update(body).digest('base64url');

/** Nonces already used, with their expiry (pruned on each check). */
const used = new Map<string, number>();
const prune = (nowMs: number) => {
  for (const [nonce, exp] of used) if (exp <= nowMs) used.delete(nonce);
};

export const issueUploadToken = (
  authSecret: string,
  claims: UploadTokenClaims,
  now: Date,
): { token: string; expiresAt: Date } => {
  const exp = now.getTime() + UPLOAD_TOKEN_TTL_MS;
  const payload: Payload = { v: 1, ...claims, nonce: randomBytes(16).toString('base64url'), exp };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return { token: `${body}.${sign(authSecret, body)}`, expiresAt: new Date(exp) };
};

/**
 * Verifies and CONSUMES a token for `op` on `target`. Every failure is the same 401, so the response
 * reveals nothing about which check failed.
 */
export const consumeUploadToken = (
  authSecret: string,
  token: string | undefined,
  op: UploadOperation,
  target: string,
  now: Date,
): UploadTokenClaims => {
  const invalid = new AppError('UNAUTHENTICATED');
  if (!token || token.length > 2000) throw invalid;
  const [body, mac] = token.split('.');
  if (!body || !mac) throw invalid;
  const expected = Buffer.from(sign(authSecret, body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalid;
  let payload: Payload;
  try {
    const parsed = Payload.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    if (!parsed.success) throw invalid;
    payload = parsed.data;
  } catch {
    throw invalid;
  }
  const nowMs = now.getTime();
  prune(nowMs);
  if (
    payload.op !== op ||
    payload.target !== target ||
    payload.exp <= nowMs ||
    used.has(payload.nonce)
  ) {
    throw invalid;
  }
  used.set(payload.nonce, payload.exp);
  return { sid: payload.sid, uid: payload.uid, op: payload.op, target: payload.target };
};
