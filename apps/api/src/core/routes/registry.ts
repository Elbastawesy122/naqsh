// Route registry (F2, §16.1, §23.3, §23.5 F2). Every route comes from the F1 API catalog: the
// access rule (session, permission, step-up) is derived from the catalog entry, never declared by
// the handler, so a module cannot mount an endpoint without its catalogued permission.
//
// - Implemented endpoints: guard → body validated against the catalog's request contract → handler.
// - Every other /api endpoint: a temporary route that requires a valid (MFA) session and answers
//   501 NOT_IMPLEMENTED until its phase replaces it (F2 acceptance criterion).
// - /integrations/v1 endpoints are not mounted here: N1 mounts them with service-key auth (§12.6).
// - CSRF (F3, §14.4): state-changing calls on a full session must carry the session-bound token.
import * as contracts from '@naqsh/contracts';
import { type Access, API_CATALOG, type Endpoint, requiresStepUp } from '@naqsh/contracts';
import { type Request, type Response, Router } from 'express';

import { can, isStepUpPermission } from '../auth/permissions.js';
import {
  type AuthSession,
  hasFreshReauth,
  loadSession,
  readCookie,
  SESSION_COOKIE,
} from '../auth/session.js';
import type { Config } from '../config.js';
import { assertCsrfToken, isStateChanging } from '../http/csrf.js';
import { type RequestContext, requestContext } from '../context.js';
import type { Db } from '../db/client.js';
import { AppError, parseOrThrow } from '../errors.js';
import type { Logger } from '../logger.js';
import { getSettings } from '../settings/settings.service.js';

export interface CoreDeps {
  readonly db: Db;
  readonly config: Config;
  readonly logger: Logger;
  /** Injectable clock (tests control time for idle and step-up windows). */
  readonly now: () => Date;
}

export interface HandlerArgs {
  readonly req: Request;
  readonly res: Response;
  readonly deps: CoreDeps;
  readonly context: RequestContext;
  /** Present on every route whose access is not 'public'. */
  readonly session: AuthSession | undefined;
  /** The request body parsed by the catalog contract (undefined when the entry has none). */
  readonly body: unknown;
  readonly now: Date;
}

export type RouteHandler = (args: HandlerArgs) => Promise<void>;

export interface RouteImplementation {
  readonly method: Endpoint['method'];
  /** Catalog path, with `{param}` placeholders. */
  readonly path: string;
  readonly handler: RouteHandler;
}

type BodySchema = Parameters<typeof parseOrThrow>[0];
const contractRegistry = contracts as unknown as Readonly<Record<string, unknown>>;

const isSchema = (value: unknown): value is BodySchema =>
  typeof value === 'object' &&
  value !== null &&
  'safeParse' in value &&
  typeof value.safeParse === 'function';

/** The request contract that validates the body, if the entry declares one. */
const bodySchemaFor = (endpoint: Endpoint): BodySchema | undefined => {
  if (!endpoint.request || endpoint.method === 'GET' || endpoint.multipart) return undefined;
  const schema = contractRegistry[endpoint.request];
  if (!isSchema(schema)) {
    throw new Error(`Catalog contract "${endpoint.request}" is not an exported Zod schema`);
  }
  return schema;
};

export const toExpressPath = (path: string): string => path.replace(/\{(\w+)\}/g, ':$1');
const keyOf = (method: string, path: string) => `${method} ${path}`;

/**
 * Layers 1 and 2 of §8.1 plus step-up (§14.3) for one access rule. Returns the session (undefined
 * for public routes). Order: no session → 401; no MFA → 401; no permission → 403; stale
 * re-authentication → 401 REAUTH_REQUIRED.
 */
export const authorize = async (
  deps: CoreDeps,
  req: Request,
  endpoint: Endpoint,
  now: Date,
): Promise<AuthSession | undefined> => {
  const { access } = endpoint;
  if (access.kind === 'public') return undefined;
  if (access.kind === 'integration') {
    throw new Error('Integration endpoints are not served by the session router');
  }
  const timeouts = await getSettings(
    deps.db,
    ['CFG-09.inactivity_minutes', 'CFG-09.reauth_window_minutes'],
    deps.logger,
  );
  const session = await loadSession(
    deps.db,
    readCookie(req, SESSION_COOKIE),
    {
      idleMinutes: timeouts['CFG-09.inactivity_minutes'],
      reauthMinutes: timeouts['CFG-09.reauth_window_minutes'],
    },
    now,
  );
  if (!session) throw new AppError('UNAUTHENTICATED');
  if (access.kind !== 'pre_mfa' && !session.mfaVerified) throw new AppError('UNAUTHENTICATED');
  if (access.kind === 'permission' && !can(session.roles, access.permission)) {
    throw new AppError('FORBIDDEN');
  }
  if (
    requiresStepUp(endpoint, isStepUpPermission) &&
    !hasFreshReauth(session, timeouts['CFG-09.reauth_window_minutes'], now)
  ) {
    throw new AppError('REAUTH_REQUIRED');
  }
  return session;
};

const notImplemented: RouteHandler = () => Promise.reject(new AppError('NOT_IMPLEMENTED'));
const PLACEHOLDER_ACCESS: Access = { kind: 'session' };

const mount = (
  router: Router,
  deps: CoreDeps,
  endpoint: Endpoint,
  access: Access,
  handler: RouteHandler,
) => {
  const bodySchema = handler === notImplemented ? undefined : bodySchemaFor(endpoint);
  const guarded: Endpoint = { ...endpoint, access };
  const method = endpoint.method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete';
  router[method](toExpressPath(endpoint.path), async (req, res) => {
    const now = deps.now();
    const context = requestContext(req);
    const session = await authorize(deps, req, guarded, now);
    if (session) context.session = session;
    // CSRF token on every state-changing call of a full (MFA-complete) session (§14.4). Public and
    // pre-MFA calls rely on the Origin check (originGuard) and SameSite=Lax.
    if (session?.mfaVerified && access.kind !== 'pre_mfa' && isStateChanging(req.method)) {
      assertCsrfToken(req, deps.config.AUTH_SECRET, session.sessionId);
    }
    const body = bodySchema ? parseOrThrow(bodySchema, req.body) : undefined;
    await handler({ req, res, deps, context, session, body, now });
  });
};

/** The /api router: implemented endpoints first, then placeholders for the rest of the catalog. */
export const buildApiRouter = (
  deps: CoreDeps,
  implementations: readonly RouteImplementation[],
  catalog: readonly Endpoint[] = API_CATALOG,
): Router => {
  const byKey = new Map(
    catalog.map((endpoint) => [keyOf(endpoint.method, endpoint.path), endpoint]),
  );
  const implemented = new Map<string, RouteImplementation>();
  for (const implementation of implementations) {
    const key = keyOf(implementation.method, implementation.path);
    if (!byKey.has(key)) throw new Error(`Route ${key} is not in the API catalog`);
    if (implemented.has(key)) throw new Error(`Route ${key} is implemented twice`);
    implemented.set(key, implementation);
  }

  const router = Router();
  // Literal paths before parameterized ones, so e.g. /requests/{x}/submit can't be shadowed.
  const ordered = [...catalog].sort(
    (a, b) => Number(a.path.includes('{')) - Number(b.path.includes('{')),
  );
  for (const endpoint of ordered) {
    if (!endpoint.path.startsWith('/api/')) continue; // /integrations/v1 → N1
    const implementation = implemented.get(keyOf(endpoint.method, endpoint.path));
    if (implementation) mount(router, deps, endpoint, endpoint.access, implementation.handler);
    else mount(router, deps, endpoint, PLACEHOLDER_ACCESS, notImplemented);
  }
  return router;
};
