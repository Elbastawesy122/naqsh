// D1 endpoints: query, verify, protected export. Access comes from the F1 catalog (audit.read,
// audit.verify, audit.export with step-up) through the registry.
import {
  type AuditExportRequest,
  AuditExportResponse,
  AuditLogPage,
  AuditQuery,
  AuditVerifyResponse,
} from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type CoreDeps,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import { exportAudit, queryAudit, verifyChain } from './audit.service.js';

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};

export const createAuditRoutes = (core: Pick<CoreDeps, 'db'>): readonly RouteImplementation[] => {
  const { db } = core;
  return [
    {
      method: 'GET',
      path: '/api/audit-logs',
      handler: async (args) => {
        const query = parseOrThrow(AuditQuery, args.req.query);
        args.res.json(AuditLogPage.parse(await queryAudit(db, query)));
      },
    },
    {
      method: 'POST',
      path: '/api/audit-logs/verify',
      handler: async (args) => {
        const result = await verifyChain(db, actorOf(args), args.context.correlationId, args.now);
        args.res.json(AuditVerifyResponse.parse(result));
      },
    },
    {
      method: 'POST',
      path: '/api/audit-logs/export',
      handler: async (args) => {
        const body = args.body as z.output<typeof AuditExportRequest>;
        const result = await exportAudit(
          db,
          actorOf(args),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.set('Cache-Control', 'no-store').json(AuditExportResponse.parse(result));
      },
    },
  ];
};
