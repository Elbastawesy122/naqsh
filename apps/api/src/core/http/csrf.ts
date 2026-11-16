// CSRF protection (F3, §14.4: SameSite=Lax + a session-bound token in a custom header on every
// state-changing request + an Origin check).
//
// 1. Origin check (`originGuard`, every state-changing /api request, signed in or not): the
//    `Origin` header must be one of APP_ORIGINS. Without an Origin header the request is accepted
//    only when `Sec-Fetch-Site: same-origin`. Covers login and the pre-MFA steps, which have no
//    token yet.
// 2. Token (`assertCsrfToken`, state-changing requests on MFA-complete sessions): `X-CSRF-Token`
//    must equal HMAC-SHA256(AUTH_SECRET, "csrf|" + session id). It is derived, not stored, so it
//    changes whenever the session id does (login, MFA completion) and dies with the session. The
//    browser gets it from GET /api/auth/me and keeps it in memory only (apps/web/src/lib/api/csrf.ts).
import { createHmac, timingSafeEqual } from 'node:crypto';

import type { Request, RequestHandler } from 'express';

import { AppError } from '../errors.js';
import { requestContext } from '../context.js';

export const CSRF_HEADER = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const isStateChanging = (method: string): boolean => !SAFE_METHODS.has(method.toUpperCase());

export const csrfTokenFor = (secret: string, sessionId: string): string =>
  createHmac('sha256', secret).update(`csrf|${sessionId}`, 'utf8').digest('base64url');

export const assertCsrfToken = (req: Request, secret: string, sessionId: string): void => {
  const provided = req.get(CSRF_HEADER);
  const expected = Buffer.from(csrfTokenFor(secret, sessionId));
  if (provided?.length !== expected.length || !timingSafeEqual(Buffer.from(provided), expected)) {
    throw new AppError('CSRF_INVALID');
  }
};

export const originGuard =
  (allowedOrigins: readonly string[]): RequestHandler =>
  (req, _res, next) => {
    if (!isStateChanging(req.method) || !req.path.startsWith('/api/')) {
      next();
      return;
    }
    const origin = req.get('origin');
    const ok =
      origin !== undefined
        ? allowedOrigins.includes(origin)
        : req.get('sec-fetch-site') === 'same-origin';
    if (!ok) {
      requestContext(req).logger.warn('rejected state-changing request: origin not allowed', {
        method: req.method,
        path: req.path,
      });
      next(new AppError('CSRF_INVALID'));
      return;
    }
    next();
  };
