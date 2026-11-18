// Approval workflow routes (C1). Access comes from the F1 catalog; the decision route is
// `step_authority` (always step-up) and the authority itself is resolved per decision by the policy
// (principal or effective delegation, never the requester). Bodies are parsed by the registry.
import type {
  CancelApprovedRequest,
  CancelRequest,
  StepDecisionRequest,
  SubmitRequest,
  WithdrawRequest,
} from '@naqsh/contracts';
import { RequestNo, Uuid } from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type CoreDeps,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import {
  approvalInbox,
  cancelApproved,
  cancelPending,
  decideStep,
  requestTimeline,
  submitRequest,
  withdrawRequest,
} from './approvals.service.js';

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};
const requestNoOf = (args: HandlerArgs) => parseOrThrow(RequestNo, args.req.params['requestNo']);

export const createApprovalRoutes = (
  core: Pick<CoreDeps, 'db' | 'config'>,
): readonly RouteImplementation[] => {
  const deps = { db: core.db, config: core.config };
  return [
    {
      method: 'POST',
      path: '/api/requests/{requestNo}/submit',
      handler: async (args) => {
        const body = args.body as z.output<typeof SubmitRequest>;
        args.res.json(
          await submitRequest(
            deps,
            actorOf(args),
            requestNoOf(args),
            body,
            args.context.correlationId,
            args.now,
          ),
        );
      },
    },
    {
      method: 'POST',
      path: '/api/requests/{requestNo}/withdraw',
      handler: async (args) => {
        const body = args.body as z.output<typeof WithdrawRequest>;
        args.res.json(
          await withdrawRequest(
            deps,
            actorOf(args),
            requestNoOf(args),
            body,
            args.context.correlationId,
            args.now,
          ),
        );
      },
    },
    {
      method: 'POST',
      path: '/api/requests/{requestNo}/cancel-pending',
      handler: async (args) => {
        const body = args.body as z.output<typeof CancelRequest>;
        args.res.json(
          await cancelPending(
            deps,
            actorOf(args),
            requestNoOf(args),
            body,
            args.context.correlationId,
            args.now,
          ),
        );
      },
    },
    {
      method: 'POST',
      path: '/api/requests/{requestNo}/cancel-approved',
      handler: async (args) => {
        const body = args.body as z.output<typeof CancelApprovedRequest>;
        args.res.json(
          await cancelApproved(
            deps,
            actorOf(args),
            requestNoOf(args),
            body,
            args.context.correlationId,
            args.now,
          ),
        );
      },
    },
    {
      method: 'GET',
      path: '/api/requests/{requestNo}/timeline',
      handler: async (args) => {
        args.res.json(await requestTimeline(core.db, actorOf(args), requestNoOf(args)));
      },
    },
    {
      method: 'GET',
      path: '/api/approvals/inbox',
      handler: async (args) => {
        args.res.json(await approvalInbox(core.db, actorOf(args), args.now));
      },
    },
    {
      method: 'POST',
      path: '/api/approvals/steps/{stepId}/decision',
      handler: async (args) => {
        const stepId = parseOrThrow(Uuid, args.req.params['stepId']);
        const body = args.body as z.output<typeof StepDecisionRequest>;
        args.res.json(
          await decideStep(deps, actorOf(args), stepId, body, args.context.correlationId, args.now),
        );
      },
    },
  ];
};
