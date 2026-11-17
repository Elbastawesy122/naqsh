// /integrations/v1: the API n8n calls (N1, §12.6, ADR-N1-01). Mounted by app.ts BEFORE the origin
// secret check, because n8n does not come through Vercel. Its own controls:
//  - every route comes from the F1 catalog (access kind 'integration' with its scope);
//  - Bearer service key (hash in integration_clients) holding the route's scope;
//  - a browser can't use it: requests with an Origin header or a session cookie are refused;
//  - its own rate limit and JSON body limit;
//  - the service key is useless on /api (that router reads only session cookies).
// Vercel rewrites only /api/*, so these paths are never served through the web origin.
import * as contracts from '@naqsh/contracts';
import { API_CATALOG, type Endpoint } from '@naqsh/contracts';
import express, { type Request, type Response, Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

import {
  AppError,
  type CoreDeps,
  parseOrThrow,
  requestContext,
  SESSION_COOKIE,
} from '../../core/index.js';
import { authenticateIntegration, type IntegrationClientRef } from './integration.service.js';

export const INTEGRATION_PREFIX = '/integrations/v1';

export interface IntegrationHandlerArgs {
  readonly req: Request;
  readonly res: Response;
  readonly deps: CoreDeps;
  readonly client: IntegrationClientRef;
  readonly body: unknown;
  readonly now: Date;
}

export interface IntegrationRoute {
  readonly method: Endpoint['method'];
  /** Full catalog path, e.g. `/integrations/v1/deliveries/claim`. */
  readonly path: string;
  readonly handler: (args: IntegrationHandlerArgs) => Promise<void>;
}

type BodySchema = Parameters<typeof parseOrThrow>[0];
const registry = contracts as unknown as Readonly<Record<string, BodySchema | undefined>>;

export const buildIntegrationRouter = (
  deps: CoreDeps,
  routes: readonly IntegrationRoute[],
  catalog: readonly Endpoint[] = API_CATALOG,
): Router => {
  const router = Router();
  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 600,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(requestContext(req).clientIp),
      handler: (_req, _res, next) => {
        next(new AppError('RATE_LIMITED'));
      },
    }),
  );
  router.use((req, _res, next) => {
    const hasSessionCookie = (req.get('cookie') ?? '').includes(`${SESSION_COOKIE}=`);
    if (req.get('origin') !== undefined || hasSessionCookie) {
      next(new AppError('FORBIDDEN'));
      return;
    }
    next();
  });
  router.use(express.json({ limit: '100kb', strict: true }));

  for (const route of routes) {
    const endpoint = catalog.find((e) => e.method === route.method && e.path === route.path);
    if (endpoint?.access.kind !== 'integration') {
      throw new Error(`Integration route ${route.method} ${route.path} is not in the catalog`);
    }
    const scope = endpoint.access.scope;
    const schema =
      endpoint.request && endpoint.method !== 'GET' ? registry[endpoint.request] : undefined;
    if (endpoint.request && endpoint.method !== 'GET' && !schema) {
      throw new Error(`Catalog contract "${endpoint.request}" is not exported`);
    }
    const method = route.method.toLowerCase() as 'get' | 'post';
    const subPath = route.path.slice(INTEGRATION_PREFIX.length).replace(/\{(\w+)\}/g, ':$1');
    router[method](subPath, async (req, res) => {
      const now = deps.now();
      const client = await authenticateIntegration(deps.db, req.get('authorization'), scope);
      requestContext(req).logger.info('integration call', {
        client: client.name,
        method: route.method,
        path: route.path,
      });
      const body = schema ? parseOrThrow(schema, req.body) : undefined;
      await route.handler({ req, res, deps, client, body, now });
    });
  }
  router.use((_req, _res, next) => {
    next(new AppError('NOT_FOUND'));
  });
  return router;
};
