// Retention review routes (OD-6). Access from the catalog: retention.read (Auditor, Senior
// Management), retention.review (Auditor, step-up), retention.decide_disposal (SM, step-up).
import type {
  DisposalDecisionRequest,
  ReviewRetentionRequest,
  SetLegalHoldRequest,
} from '@naqsh/contracts';
import { RetentionReviewListQuery, Uuid } from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  type CoreDeps,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import {
  decideDisposal,
  listRetentionReviews,
  reviewRecord,
  setLegalHold,
} from './retention-review.js';

const actorOf = ({ session }: HandlerArgs) => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};
const idOf = (args: HandlerArgs) => parseOrThrow(Uuid, args.req.params['reviewId']);

export const createRetentionRoutes = (
  core: Pick<CoreDeps, 'db'>,
): readonly RouteImplementation[] => [
  {
    method: 'GET',
    path: '/api/retention-reviews',
    handler: async (args) => {
      args.res.json(
        await listRetentionReviews(core.db, parseOrThrow(RetentionReviewListQuery, args.req.query)),
      );
    },
  },
  {
    method: 'POST',
    path: '/api/retention-reviews/{reviewId}/review',
    handler: async (args) => {
      const body = args.body as z.output<typeof ReviewRetentionRequest>;
      args.res.json(
        await reviewRecord(
          core.db,
          actorOf(args),
          idOf(args),
          body.note,
          args.context.correlationId,
          args.now,
        ),
      );
    },
  },
  {
    method: 'POST',
    path: '/api/retention-reviews/{reviewId}/legal-hold',
    handler: async (args) => {
      const body = args.body as z.output<typeof SetLegalHoldRequest>;
      args.res.json(
        await setLegalHold(
          core.db,
          actorOf(args),
          idOf(args),
          body,
          args.context.correlationId,
          args.now,
        ),
      );
    },
  },
  {
    method: 'POST',
    path: '/api/retention-reviews/{reviewId}/disposal-decision',
    handler: async (args) => {
      const body = args.body as z.output<typeof DisposalDecisionRequest>;
      args.res.json(
        await decideDisposal(
          core.db,
          actorOf(args),
          idOf(args),
          body,
          args.context.correlationId,
          args.now,
        ),
      );
    },
  },
];
