// Per-request context (F2, §16.1): the correlation id carried by every log line, audit entry and
// event, the request's logger, the trusted client address and, once a guard has run, the session.
// Kept in a WeakMap instead of on `req`/`res.locals` so it stays typed and can't be spoofed.
import { randomUUID } from 'node:crypto';

import type { Request, RequestHandler } from 'express';

import type { Logger } from './logger.js';
import type { AuthSession } from './auth/session.js';

export interface RequestContext {
  readonly correlationId: string;
  readonly logger: Logger;
  /** Set by the origin-secret middleware; only then are forwarded headers trusted (ND-37). */
  clientIp: string;
  session?: AuthSession;
}

export const CORRELATION_HEADER = 'x-correlation-id';

/** Accept a caller's correlation id only if it is short and made of safe characters. */
const SAFE_CORRELATION_ID = /^[A-Za-z0-9._:-]{1,100}$/;

export const newCorrelationId = (): string => `cor_${randomUUID()}`;

export const acceptCorrelationId = (value: unknown): string | undefined =>
  typeof value === 'string' && SAFE_CORRELATION_ID.test(value) ? value : undefined;

const contexts = new WeakMap<Request, RequestContext>();

/** Must be the first middleware, so every later step (and every error) has a context. */
export const correlationMiddleware =
  (logger: Logger): RequestHandler =>
  (req, res, next) => {
    const correlationId = acceptCorrelationId(req.get(CORRELATION_HEADER)) ?? newCorrelationId();
    res.setHeader(CORRELATION_HEADER, correlationId);
    contexts.set(req, {
      correlationId,
      logger: logger.child({ correlationId }),
      clientIp: req.socket.remoteAddress ?? 'unknown',
    });
    next();
  };

/** The request's context. Created by `correlationMiddleware`, which runs first. */
export const requestContext = (req: Request): RequestContext => {
  const existing = contexts.get(req);
  if (existing) return existing;
  throw new Error('requestContext() called before correlationMiddleware');
};
