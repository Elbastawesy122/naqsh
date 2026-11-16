// Express 5 application (F2, §16.1). Processing chain:
//   correlation id → helmet → origin secret → rate limit → Origin check (CSRF, F3) → JSON body →
//   [per route: session + activity → permission/step-up → CSRF token (F3) → Zod contract] →
//   handler → uniform error handler.
// Deviation from the §16.1 order, on purpose: the rate limit runs before the session lookup so an
// unauthenticated flood never reaches the database.
import express, { type Express } from 'express';

import { correlationMiddleware } from './core/context.js';
import { errorHandler, notFoundHandler } from './core/errors.js';
import { originGuard } from './core/http/csrf.js';
import { generalRateLimit, requireOriginSecret, securityHeaders } from './core/http/security.js';
import { coreRoutes } from './core/routes/core.routes.js';
import { buildApiRouter, type CoreDeps, type RouteImplementation } from './core/routes/registry.js';

export interface AppOptions {
  /** Endpoints implemented by modules (added by their phases). Core endpoints are always on. */
  readonly routes?: readonly RouteImplementation[];
}

export const createApp = (deps: CoreDeps, options: AppOptions = {}): Express => {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false); // client address is resolved only after the origin secret check

  app.use(correlationMiddleware(deps.logger));
  app.use(securityHeaders());
  app.use(requireOriginSecret(deps.config.ORIGIN_SECRET));
  app.use(
    generalRateLimit({
      windowMs: deps.config.RATE_LIMIT_WINDOW_MS,
      max: deps.config.RATE_LIMIT_MAX,
    }),
  );
  app.use(originGuard(deps.config.APP_ORIGINS));
  app.use(express.json({ limit: '100kb', strict: true }));

  app.use(buildApiRouter(deps, [...coreRoutes, ...(options.routes ?? [])]));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
};
