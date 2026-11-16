// A2 supplier endpoints. Access rules (suppliers.read/manage/approve/suspend, step-up) come from
// the F1 catalog via the registry.
import {
  type CreateSupplierRequest,
  Page,
  PageQuery,
  SupplierDto,
  type SupplierReasonRequest,
  type UpdateSupplierRequest,
  Uuid,
} from '@naqsh/contracts';
import { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import {
  createSupplier,
  getSupplier,
  listSuppliers,
  type SupplierServiceDeps,
  transitionSupplier,
  updateSupplier,
} from './suppliers.service.js';

const SupplierListQuery = PageQuery.extend({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REJECTED']).optional(),
});
const SupplierPage = Page(SupplierDto);

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};
const supplierId = (args: HandlerArgs) => parseOrThrow(Uuid, args.req.params['supplierId']);

export const createSupplierRoutes = (deps: SupplierServiceDeps): readonly RouteImplementation[] => {
  const transition =
    (kind: 'approve' | 'reject' | 'suspend' | 'reactivate'): RouteImplementation['handler'] =>
    async (args) => {
      const reason = (args.body as z.output<typeof SupplierReasonRequest> | undefined)?.reason;
      const supplier = await transitionSupplier(
        deps,
        actorOf(args),
        supplierId(args),
        kind,
        reason,
        args.context.correlationId,
        args.now,
      );
      args.res.json(SupplierDto.parse(supplier));
    };

  return [
    {
      method: 'GET',
      path: '/api/suppliers',
      handler: async (args) => {
        const query = parseOrThrow(SupplierListQuery, args.req.query);
        args.res.json(SupplierPage.parse(await listSuppliers(deps.db, query)));
      },
    },
    {
      method: 'GET',
      path: '/api/suppliers/{supplierId}',
      handler: async (args) => {
        args.res.json(SupplierDto.parse(await getSupplier(deps.db, supplierId(args))));
      },
    },
    {
      method: 'POST',
      path: '/api/suppliers',
      handler: async (args) => {
        const body = args.body as z.output<typeof CreateSupplierRequest>;
        const supplier = await createSupplier(
          deps,
          actorOf(args),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.status(201).json(SupplierDto.parse(supplier));
      },
    },
    {
      method: 'PATCH',
      path: '/api/suppliers/{supplierId}',
      handler: async (args) => {
        const body = args.body as z.output<typeof UpdateSupplierRequest>;
        const supplier = await updateSupplier(
          deps,
          actorOf(args),
          supplierId(args),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.json(SupplierDto.parse(supplier));
      },
    },
    { method: 'POST', path: '/api/suppliers/{supplierId}/approve', handler: transition('approve') },
    { method: 'POST', path: '/api/suppliers/{supplierId}/reject', handler: transition('reject') },
    { method: 'POST', path: '/api/suppliers/{supplierId}/suspend', handler: transition('suspend') },
    {
      method: 'POST',
      path: '/api/suppliers/{supplierId}/reactivate',
      handler: transition('reactivate'),
    },
  ];
};
