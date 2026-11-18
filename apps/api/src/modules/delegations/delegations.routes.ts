// Delegation routes (C2). Access from the catalog; the create route is multipart (the signed
// document is the `file` part, `projectIds` a comma-separated field). Approve/reject/end are
// step-up through their permissions.
import type { EndDelegationRequest, RejectDelegationRequest } from '@naqsh/contracts';
import { CreateDelegationFields, Uuid } from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  type CoreDeps,
  getSetting,
  type HandlerArgs,
  type ObjectStorage,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import { readUpload } from '../attachments/index.js';
import {
  decideDelegation,
  delegationDocument,
  endDelegationEarly,
  listDelegations,
  requestDelegation,
} from './delegations.service.js';

const actorOf = ({ session }: HandlerArgs) => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};
const idOf = (args: HandlerArgs) => parseOrThrow(Uuid, args.req.params['delegationId']);

/** RFC 6266 filename for any (Arabic) name, plus an ASCII fallback. */
const contentDisposition = (name: string) => {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

export const createDelegationRoutes = (
  core: Pick<CoreDeps, 'db' | 'logger' | 'config'>,
  storage: ObjectStorage,
): readonly RouteImplementation[] => {
  const deps = { db: core.db, logger: core.logger, config: core.config, storage };
  return [
    {
      method: 'GET',
      path: '/api/delegations/candidates',
      handler: async (args) => {
        const users = await core.db.user.findMany({
          where: { status: 'ACTIVE', pseudonymizedAt: null },
          select: { id: true, fullName: true },
          orderBy: { fullName: 'asc' },
          take: 500,
        });
        args.res.json({ items: users.map((u) => ({ id: u.id, label: u.fullName })) });
      },
    },
    {
      method: 'GET',
      path: '/api/delegations',
      handler: async (args) => {
        args.res.json(await listDelegations(core.db, actorOf(args), args.now));
      },
    },
    {
      method: 'POST',
      path: '/api/delegations',
      handler: async (args) => {
        const maxBytes = await getSetting(core.db, 'CFG-03.max_file_size_bytes', core.logger);
        const upload = await readUpload(args.req, maxBytes);
        const { projectIds, maxAmount, delegatorId, notifiedAt, ...rest } = upload.fields;
        const fields = parseOrThrow(CreateDelegationFields, {
          ...rest,
          projectIds: (projectIds ?? '')
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean),
          ...(maxAmount ? { maxAmount } : {}),
          ...(delegatorId ? { delegatorId } : {}),
          ...(notifiedAt ? { notifiedAt } : {}),
        });
        const dto = await requestDelegation(
          deps,
          actorOf(args),
          fields,
          { fileName: upload.fileName, bytes: upload.bytes },
          args.context.correlationId,
          args.now,
        );
        args.res.status(201).json(dto);
      },
    },
    {
      method: 'POST',
      path: '/api/delegations/{delegationId}/approve',
      handler: async (args) => {
        args.res.json(
          await decideDelegation(
            deps,
            actorOf(args),
            idOf(args),
            'APPROVE',
            undefined,
            args.context.correlationId,
            args.now,
          ),
        );
      },
    },
    {
      method: 'POST',
      path: '/api/delegations/{delegationId}/reject',
      handler: async (args) => {
        const body = args.body as z.output<typeof RejectDelegationRequest>;
        args.res.json(
          await decideDelegation(
            deps,
            actorOf(args),
            idOf(args),
            'REJECT',
            body.reason,
            args.context.correlationId,
            args.now,
          ),
        );
      },
    },
    {
      method: 'POST',
      path: '/api/delegations/{delegationId}/end',
      handler: async (args) => {
        const body = args.body as z.output<typeof EndDelegationRequest>;
        args.res.json(
          await endDelegationEarly(
            deps,
            actorOf(args),
            idOf(args),
            body.reason,
            args.context.correlationId,
            args.now,
          ),
        );
      },
    },
    {
      method: 'GET',
      path: '/api/delegations/{delegationId}/document',
      handler: async (args) => {
        const { file, object } = await delegationDocument(
          deps,
          actorOf(args),
          idOf(args),
          args.context.correlationId,
          args.now,
        );
        args.res
          .status(200)
          .set({
            'Content-Type': file.detectedMime,
            'Content-Disposition': contentDisposition(file.originalName),
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
            'Content-Security-Policy': "default-src 'none'; sandbox",
          })
          .send(object.body);
      },
    },
  ];
};
