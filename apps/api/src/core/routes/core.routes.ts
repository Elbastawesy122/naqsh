// Endpoints owned by F2 (catalog module "core"). Access rules come from the catalog via the
// registry; handlers only do the work.
import { LookupResponse, SettingKey, type UpdateSettingRequest } from '@naqsh/contracts';
import type { z } from 'zod';

import { withTransaction } from '../db/transaction.js';
import { AppError, parseOrThrow } from '../errors.js';
import { errorFields } from '../logger.js';
import { lookupProjects, lookupSuppliers, lookupUsers } from '../lookups/lookups.js';
import { listSettings, updateSetting } from '../settings/settings.service.js';
import type { HandlerArgs, RouteImplementation } from './registry.js';

const requireSession = ({ session }: HandlerArgs) => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};

const sendLookup = (args: HandlerArgs, items: z.input<typeof LookupResponse>['items']) => {
  args.res.json(LookupResponse.parse({ items }));
};

export const coreRoutes: readonly RouteImplementation[] = [
  {
    // Catalog access 'public' = no session; the origin secret still applies (§14.4), so this is
    // reached through the Vercel rewrite (F4 criterion, §18.2 smoke test). Railway's deploy
    // healthcheck sends no custom headers, so it must not be pointed at this path (docs/backend-core.md §3).
    method: 'GET',
    path: '/api/health',
    handler: async ({ res, deps, context }) => {
      try {
        await deps.db.$queryRaw`SELECT 1`;
        res.json({ status: 'ok', database: 'ok' });
      } catch (error) {
        context.logger.error('health check: database unavailable', errorFields(error));
        res.status(503).json({ status: 'unavailable', database: 'unavailable' });
      }
    },
  },
  {
    method: 'GET',
    path: '/api/lookups/projects',
    handler: async (args) => {
      sendLookup(args, await lookupProjects(args.deps.db, requireSession(args)));
    },
  },
  {
    method: 'GET',
    path: '/api/lookups/suppliers',
    handler: async (args) => {
      sendLookup(args, await lookupSuppliers(args.deps.db));
    },
  },
  {
    method: 'GET',
    path: '/api/lookups/users',
    handler: async (args) => {
      sendLookup(args, await lookupUsers(args.deps.db));
    },
  },
  {
    method: 'GET',
    path: '/api/settings',
    handler: async ({ res, deps }) => {
      res.json({ items: await listSettings(deps.db) });
    },
  },
  {
    method: 'PATCH',
    path: '/api/settings/{key}',
    handler: async (args) => {
      const session = requireSession(args);
      const key = parseOrThrow(SettingKey, args.req.params['key']);
      const body = args.body as z.output<typeof UpdateSettingRequest>;
      const setting = await withTransaction(args.deps.db, (tx) =>
        updateSetting(tx, {
          key,
          value: body.value,
          reason: body.reason,
          actorUserId: session.userId,
          correlationId: args.context.correlationId,
          now: args.now,
        }),
      );
      args.res.json(setting);
    },
  },
];
