// N1 routes. Session side (/api): own in-app notifications (the bell) and the Admin integration
// screen (`integration.manage`). Integration side (/integrations/v1): delivery claim and result.
import {
  AcknowledgeFailureRequest,
  ClaimDeliveryRequest,
  DeliveryResultRequest,
  ExceptionsResponse,
  WorkflowFailureRequest,
  WorkflowFailureResponse,
  IntegrationEventDto,
  NotificationDto,
} from '@naqsh/contracts';
import { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type CoreDeps,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import type { IntegrationRoute } from './integration.router.js';
import { claimDelivery, recordDeliveryResult } from './integration.service.js';
import {
  claimAlert,
  dueAlerts,
  periodReport,
  recordWorkflowFailure,
} from './monitoring.service.js';

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};

const Uuid = z.uuid();
const param = (args: { req: { params: Record<string, unknown> } }, name: string) => {
  const parsed = Uuid.safeParse(args.req.params[name]);
  if (!parsed.success) throw new AppError('NOT_FOUND');
  return parsed.data;
};

const NotificationsQuery = z.strictObject({
  unread: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const EventsQuery = z.strictObject({
  status: z.enum(['PENDING', 'RETRYING', 'DISPATCHED', 'DEAD', 'EXPIRED']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const FailuresQuery = z.strictObject({
  acknowledged: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const createNotificationRoutes = (
  core: Pick<CoreDeps, 'db' | 'logger'>,
): readonly RouteImplementation[] => {
  const { db } = core;
  return [
    {
      method: 'GET',
      path: '/api/notifications',
      handler: async (args) => {
        const query = parseOrThrow(NotificationsQuery, args.req.query);
        const userId = actorOf(args).userId;
        const [rows, unreadCount] = await Promise.all([
          db.notification.findMany({
            where: { userId, ...(query.unread === 'true' ? { readAt: null } : {}) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: query.limit,
          }),
          db.notification.count({ where: { userId, readAt: null } }),
        ]);
        args.res.json({
          items: rows.map((n) =>
            NotificationDto.parse({
              id: n.id,
              type: n.type,
              title: n.title,
              link: n.link,
              priority: n.priority,
              readAt: n.readAt?.toISOString() ?? null,
              createdAt: n.createdAt.toISOString(),
            }),
          ),
          unreadCount,
        });
      },
    },
    {
      method: 'POST',
      path: '/api/notifications/{notificationId}/read',
      handler: async (args) => {
        const id = param(args, 'notificationId');
        const userId = actorOf(args).userId;
        const owned = await db.notification.findFirst({
          where: { id, userId },
          select: { id: true },
        });
        if (!owned) throw new AppError('NOT_FOUND');
        await db.notification.updateMany({
          where: { id, userId, readAt: null },
          data: { readAt: args.now },
        });
        args.res.status(204).end();
      },
    },
    {
      method: 'GET',
      path: '/api/integration/events',
      handler: async (args) => {
        const query = parseOrThrow(EventsQuery, args.req.query);
        const rows = await db.outboxEvent.findMany({
          where: query.status ? { status: query.status } : {},
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit,
          select: {
            eventId: true,
            eventType: true,
            status: true,
            attempts: true,
            lastError: true,
            createdAt: true,
          },
        });
        const counts = await db.outboxEvent.groupBy({ by: ['status'], _count: { _all: true } });
        args.res.json({
          items: rows.map((e) =>
            IntegrationEventDto.parse({ ...e, createdAt: e.createdAt.toISOString() }),
          ),
          counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
        });
      },
    },
    {
      method: 'POST',
      path: '/api/integration/events/{eventId}/resend',
      handler: async (args) => {
        const eventId = param(args, 'eventId');
        const actor = actorOf(args);
        await withTransaction(db, async (tx) => {
          const { count } = await tx.outboxEvent.updateMany({
            where: { eventId, status: 'DEAD' },
            data: { status: 'RETRYING', nextAttemptAt: args.now, retrySince: args.now },
          });
          if (count === 0) {
            const exists = await tx.outboxEvent.findUnique({
              where: { eventId },
              select: { id: true },
            });
            throw new AppError(exists ? 'STATE_CONFLICT' : 'NOT_FOUND');
          }
          await writeAudit(tx, {
            actor: { type: 'PRINCIPAL', userId: actor.userId },
            action: 'integration.event_resent',
            entityType: 'outbox_event',
            entityId: eventId,
            changes: { status: { from: 'DEAD', to: 'RETRYING' } },
            correlationId: args.context.correlationId,
            occurredAt: args.now,
          });
        });
        args.res.status(204).end();
      },
    },
    {
      method: 'GET',
      path: '/api/integration/failures',
      handler: async (args) => {
        const query = parseOrThrow(FailuresQuery, args.req.query);
        const rows = await db.workflowFailure.findMany({
          where:
            query.acknowledged === undefined
              ? {}
              : { acknowledgedAt: query.acknowledged === 'true' ? { not: null } : null },
          orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          take: query.limit,
        });
        args.res.json({
          items: rows.map((f) => ({
            id: f.id,
            workflowName: f.workflowName,
            executionId: f.executionId,
            failedNode: f.failedNode,
            errorMessage: f.errorMessage,
            occurredAt: f.occurredAt.toISOString(),
            acknowledgedAt: f.acknowledgedAt?.toISOString() ?? null,
          })),
        });
      },
    },
    {
      method: 'POST',
      path: '/api/integration/failures/{failureId}/acknowledge',
      handler: async (args) => {
        const failureId = param(args, 'failureId');
        const body = AcknowledgeFailureRequest.parse(args.body ?? {});
        const actor = actorOf(args);
        await withTransaction(db, async (tx) => {
          const { count } = await tx.workflowFailure.updateMany({
            where: { id: failureId, acknowledgedAt: null },
            data: { acknowledgedAt: args.now, acknowledgedById: actor.userId },
          });
          if (count === 0) {
            const exists = await tx.workflowFailure.findUnique({
              where: { id: failureId },
              select: { id: true },
            });
            throw new AppError(exists ? 'STATE_CONFLICT' : 'NOT_FOUND');
          }
          await writeAudit(tx, {
            actor: { type: 'PRINCIPAL', userId: actor.userId },
            action: 'integration.failure_acknowledged',
            entityType: 'workflow_failure',
            entityId: failureId,
            changes: body.note ? { note: body.note } : null,
            correlationId: args.context.correlationId,
            occurredAt: args.now,
          });
        });
        args.res.status(204).end();
      },
    },
  ];
};

export const createIntegrationRoutes = (): readonly IntegrationRoute[] => [
  {
    method: 'POST',
    path: '/integrations/v1/deliveries/claim',
    handler: async ({ deps, body, res, now }) => {
      const input = ClaimDeliveryRequest.parse(body);
      res.json(
        'event_id' in input
          ? await claimDelivery(
              deps.db,
              { eventId: input.event_id, recipientUserId: input.recipient },
              now,
            )
          : await claimAlert(
              deps.db,
              { alertKey: input.alert_key, recipientUserId: input.recipient },
              now,
              deps.logger,
            ),
      );
    },
  },
  {
    method: 'POST',
    path: '/integrations/v1/deliveries/{deliveryId}/result',
    handler: async ({ deps, body, req, res, now }) => {
      await recordDeliveryResult(
        deps.db,
        param({ req }, 'deliveryId'),
        DeliveryResultRequest.parse(body),
        now,
      );
      res.status(204).end();
    },
  },
  {
    method: 'GET',
    path: '/integrations/v1/reports/{period}',
    handler: async ({ deps, req, res, now }) => {
      const raw = req.params['period'];
      const period = typeof raw === 'string' ? raw : '';
      res.json(await periodReport(deps, period, now));
    },
  },
  {
    method: 'GET',
    path: '/integrations/v1/exceptions',
    handler: async ({ deps, res, now }) => {
      res.json(ExceptionsResponse.parse({ items: await dueAlerts(deps.db, now, deps.logger) }));
    },
  },
  {
    method: 'POST',
    path: '/integrations/v1/failures',
    handler: async ({ deps, body, res, now }) => {
      const status = await recordWorkflowFailure(deps.db, WorkflowFailureRequest.parse(body), now);
      res.status(status === 'recorded' ? 201 : 200).json(WorkflowFailureResponse.parse({ status }));
    },
  },
];
