// B1 endpoints: drafts, lists and details, cancel and supersede, review flags. Access rules come
// from the F1 catalog via the registry; the service enforces requester ownership and scope.
import type { ReviewFlagDecisionRequest } from '@naqsh/contracts';
import {
  type CancelRequest,
  type CreateDraftRequest,
  Page,
  PageQuery,
  PurchaseRequestDto,
  RequestListQuery,
  RequestNo,
  ReviewFlagDto,
  type SupersedeRequest,
  type UpdateDraftRequest,
  Uuid,
} from '@naqsh/contracts';
import { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type CoreDeps,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import {
  cancelDraft,
  createDraft,
  getRequest,
  listRequests,
  supersede,
  updateDraft,
} from './requests.service.js';
import { listReviewFlags, reviewFlag } from './review-flags.service.js';

const RequestPage = Page(PurchaseRequestDto);
const FlagPage = Page(ReviewFlagDto);
const FlagListQuery = PageQuery.extend({
  status: z.enum(['OPEN', 'NO_ISSUE', 'FOLLOW_UP']).optional(),
});

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};
const requestNoOf = (args: HandlerArgs) => parseOrThrow(RequestNo, args.req.params['requestNo']);

export const createRequestRoutes = (core: Pick<CoreDeps, 'db'>): readonly RouteImplementation[] => {
  const { db } = core;
  return [
    {
      method: 'GET',
      path: '/api/requests',
      handler: async (args) => {
        const query = parseOrThrow(RequestListQuery, args.req.query);
        args.res.json(RequestPage.parse(await listRequests(db, actorOf(args), query)));
      },
    },
    {
      method: 'GET',
      path: '/api/requests/{requestNo}',
      handler: async (args) => {
        args.res.json(
          PurchaseRequestDto.parse(await getRequest(db, actorOf(args), requestNoOf(args))),
        );
      },
    },
    {
      method: 'POST',
      path: '/api/requests',
      handler: async (args) => {
        const body = args.body as z.output<typeof CreateDraftRequest>;
        const created = await createDraft(
          db,
          actorOf(args),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.status(201).json(PurchaseRequestDto.parse(created));
      },
    },
    {
      method: 'PATCH',
      path: '/api/requests/{requestNo}',
      handler: async (args) => {
        const body = args.body as z.output<typeof UpdateDraftRequest>;
        const updated = await updateDraft(
          db,
          actorOf(args),
          requestNoOf(args),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.json(PurchaseRequestDto.parse(updated));
      },
    },
    {
      method: 'POST',
      path: '/api/requests/{requestNo}/cancel',
      handler: async (args) => {
        const body = args.body as z.output<typeof CancelRequest>;
        const cancelled = await cancelDraft(
          db,
          actorOf(args),
          requestNoOf(args),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.json(PurchaseRequestDto.parse(cancelled));
      },
    },
    {
      method: 'POST',
      path: '/api/requests/{requestNo}/supersede',
      handler: async (args) => {
        const body = args.body as z.output<typeof SupersedeRequest>;
        const created = await supersede(
          db,
          actorOf(args),
          requestNoOf(args),
          body.reason,
          args.context.correlationId,
          args.now,
        );
        args.res.status(201).json(PurchaseRequestDto.parse(created));
      },
    },
    {
      method: 'GET',
      path: '/api/review-flags',
      handler: async (args) => {
        const query = parseOrThrow(FlagListQuery, args.req.query);
        args.res.json(FlagPage.parse(await listReviewFlags(db, query)));
      },
    },
    {
      method: 'POST',
      path: '/api/review-flags/{flagId}/review',
      handler: async (args) => {
        const body = args.body as z.output<typeof ReviewFlagDecisionRequest>;
        const flag = await reviewFlag(
          db,
          actorOf(args),
          parseOrThrow(Uuid, args.req.params['flagId']),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.json(ReviewFlagDto.parse(flag));
      },
    },
  ];
};
