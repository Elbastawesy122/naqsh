// HTTP security middleware (F2, §14.4, §14.5, D-42, ND-37).
import { createHash, timingSafeEqual } from 'node:crypto';

import type { RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';

import { requestContext } from '../context.js';
import { AppError, errorBody } from '../errors.js';

/** Header Vercel's external rewrite adds to every proxied /api request (§14.4). */
export const ORIGIN_SECRET_HEADER = 'x-origin-secret';

/** Security headers (§14.5): HSTS, CSP, nosniff, frame-ancestors 'none'. The API serves JSON only. */
export const securityHeaders = (): RequestHandler =>
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
  });

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** Constant-time comparison (hashing first makes the lengths equal). */
export const secretMatches = (provided: string | undefined, expected: string): boolean =>
  provided !== undefined && timingSafeEqual(digest(provided), digest(expected));

/** First address of X-Forwarded-For as set by Vercel. Trusted only after the secret check. */
const forwardedClientIp = (header: string | undefined): string | undefined => {
  const first = header?.split(',')[0]?.trim();
  return first && first.length <= 64 ? first : undefined;
};

/**
 * Rejects any request that lacks the origin secret (§14.4): only Vercel's rewrite knows it, so the
 * Railway URL can't be used directly. Once the secret is verified, the client address forwarded by
 * Vercel is trusted for rate limiting (ND-37); otherwise it is ignored.
 *
 * No path is exempt, including /integrations/v1 and /api/health. The integration API (N1, §12.6)
 * must be reachable from n8n over the private network only, with a scoped service key; F2 mounts
 * no integration route and opens no bypass for one. N1 adds that entry point together with its
 * own authentication and a check that the request did not come through the public domain.
 */
export const requireOriginSecret =
  (secret: string): RequestHandler =>
  (req, _res, next) => {
    if (!secretMatches(req.get(ORIGIN_SECRET_HEADER), secret)) {
      requestContext(req).logger.warn('rejected request without a valid origin secret', {
        method: req.method,
        path: req.path,
      });
      next(new AppError('FORBIDDEN'));
      return;
    }
    const context = requestContext(req);
    context.clientIp = forwardedClientIp(req.get('x-forwarded-for')) ?? context.clientIp;
    next();
  };

/**
 * General per-client limit, kept in memory only (D-42: no address is stored). F3 adds stricter
 * limits on login, OTP and recovery (CFG-10).
 */
export const generalRateLimit = (options: { windowMs: number; max: number }): RequestHandler =>
  rateLimit({
    windowMs: options.windowMs,
    limit: options.max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    // The address comes from our own trusted resolution (above), not from Express' trust proxy.
    keyGenerator: (req) => ipKeyGenerator(requestContext(req).clientIp),
    validate: { xForwardedForHeader: false, trustProxy: false },
    handler: (req, res) => {
      const { correlationId } = requestContext(req);
      res.status(429).json(errorBody('RATE_LIMITED', correlationId));
    },
  });
