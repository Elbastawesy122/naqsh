// N2 monitoring services behind /integrations/v1 (§12.2, §12.4, §12.6, CFG-15). Read-only towards
// business data (D-47); they write only delivery bookkeeping, workflow failures and in-app notices.
//
// Exceptions (WF-03 polls every 15 min). The backend computes the open exceptions, and for each one
// the alert that is due now: `alert:<exception_key>:<n>` with n = whole CFG-15 intervals since the
// exception was first seen. Each (alert_key, recipient) can be claimed once, so an exception that
// stays open is re-alerted every CFG-15 hours and never more often. Audiences (§12.4):
//   ADMIN            outbox DEAD / backlog, backup failures, workflow failures
//   FINANCE_MANAGER  review flags open for more than a day
import {
  ClaimDeliveryResponse,
  type ExceptionItem,
  PeriodReportResponse,
  type WorkflowFailureRequest,
} from '@naqsh/contracts';
import type { z } from 'zod';

import {
  activeUsersWithRoles,
  AppError,
  type Db,
  getSettings,
  type Logger,
  notifyUsers,
  withTransaction,
} from '../../core/index.js';
import { periodSummary } from '../reports/index.js';
import { CLAIM_LEASE_MS } from './integration.service.js';
import { periodFromLabel, reportScheduleFrom } from './schedulers/report-periods.js';

type Exception = Omit<z.infer<typeof ExceptionItem>, 'alert_key' | 'recipients'>;
type ExceptionWithAlert = z.infer<typeof ExceptionItem>;

/** PENDING/RETRYING events older than this count as a backlog (n8n or the sender is stuck). */
export const BACKLOG_AGE_MS = 30 * 60_000;
/** Review flags left open longer than this are alerted to the Finance Manager. */
export const REVIEW_FLAG_AGE_MS = 24 * 3_600_000;

const AUDIENCE_ROLES = {
  ADMIN: ['ADMIN'],
  FINANCE_MANAGER: ['FINANCE_MANAGER'],
  AUDIT_PIN: ['AUDITOR', 'SENIOR_MANAGEMENT'],
} as const;

/** The open exceptions at `now` (without alert state). */
export const openExceptions = async (db: Db, now: Date): Promise<Exception[]> => {
  const items: Exception[] = [];
  const dead = await db.outboxEvent.aggregate({
    where: { status: 'DEAD' },
    _count: { _all: true },
    _min: { createdAt: true },
  });
  if (dead._count._all > 0 && dead._min.createdAt) {
    items.push({
      exception_key: 'outbox_dead',
      type: 'OUTBOX_DEAD',
      audience: 'ADMIN',
      summary: `${String(dead._count._all)} إشعارات تعذّر توصيلها نهائيًا. راجع شاشة التكامل وأعد الإرسال.`,
      first_seen_at: dead._min.createdAt.toISOString(),
      data: { count: dead._count._all },
    });
  }
  const backlog = await db.outboxEvent.aggregate({
    where: {
      status: { in: ['PENDING', 'RETRYING'] },
      createdAt: { lt: new Date(now.getTime() - BACKLOG_AGE_MS) },
    },
    _count: { _all: true },
    _min: { createdAt: true },
  });
  if (backlog._count._all > 0 && backlog._min.createdAt) {
    items.push({
      exception_key: 'outbox_backlog',
      type: 'OUTBOX_BACKLOG',
      audience: 'ADMIN',
      summary: `${String(backlog._count._all)} إشعارات متأخرة في الطابور لأكثر من 30 دقيقة (n8n أو المُرسِل متوقف؟).`,
      first_seen_at: backlog._min.createdAt.toISOString(),
      data: { count: backlog._count._all },
    });
  }
  const failures = await db.workflowFailure.findMany({
    where: { acknowledgedAt: null },
    orderBy: { occurredAt: 'asc' },
    take: 50,
  });
  for (const f of failures) {
    const backup = f.workflowName === 'backup.daily';
    items.push({
      exception_key: `${backup ? 'backup_failed' : 'workflow_failed'}:${f.id}`,
      type: backup ? 'BACKUP_FAILED' : 'WORKFLOW_FAILED',
      audience: 'ADMIN',
      summary: backup
        ? 'فشلت النسخة الاحتياطية اليومية. راجع السجلات وأعد التشغيل.'
        : `فشل تنفيذ ${f.workflowName}${f.failedNode ? ` في العقدة ${f.failedNode}` : ''}.`,
      first_seen_at: f.occurredAt.toISOString(),
      data: { workflow_name: f.workflowName, execution_id: f.executionId },
    });
  }
  const flags = await db.reviewFlag.aggregate({
    where: { status: 'OPEN', createdAt: { lt: new Date(now.getTime() - REVIEW_FLAG_AGE_MS) } },
    _count: { _all: true },
    _min: { createdAt: true },
  });
  if (flags._count._all > 0 && flags._min.createdAt) {
    items.push({
      exception_key: 'review_flags_open',
      type: 'REVIEW_FLAG_OPEN',
      audience: 'FINANCE_MANAGER',
      summary: `${String(flags._count._all)} تنبيهات مراجعة مفتوحة منذ أكثر من يوم.`,
      first_seen_at: flags._min.createdAt.toISOString(),
      data: { count: flags._count._all },
    });
  }
  return items;
};

const alertKeyFor = (item: Exception, now: Date, realertHours: number) => {
  const n = Math.max(
    0,
    Math.floor((now.getTime() - Date.parse(item.first_seen_at)) / (realertHours * 3_600_000)),
  );
  return `alert:${item.exception_key}:${String(n)}`;
};

/** Exceptions whose current alert still has recipients to tell (WF-03's work list). */
export const dueAlerts = async (
  db: Db,
  now: Date,
  logger?: Logger,
): Promise<ExceptionWithAlert[]> => {
  const realert = (await getSettings(db, ['CFG-15.exception_realert_hours'], logger))[
    'CFG-15.exception_realert_hours'
  ];
  const result: ExceptionWithAlert[] = [];
  for (const item of await openExceptions(db, now)) {
    const alertKey = alertKeyFor(item, now, realert);
    const users = await db.user.findMany({
      where: {
        status: 'ACTIVE',
        roles: { some: { role: { in: [...AUDIENCE_ROLES[item.audience]] } } },
      },
      select: { id: true, fullName: true, email: true },
      orderBy: { id: 'asc' },
    });
    const sent = new Set(
      (
        await db.notificationDelivery.findMany({
          where: { deliveryKey: alertKey, status: 'SENT' },
          select: { recipient: true },
        })
      ).map((d) => d.recipient),
    );
    const recipients = users
      .filter((u) => !sent.has(u.id))
      .map((u) => ({ user_id: u.id, name: u.fullName, email: u.email }));
    if (recipients.length > 0) result.push({ ...item, alert_key: alertKey, recipients });
  }
  return result;
};

/**
 * Claims one alert for one recipient (WF-03). Only an alert the backend lists as due right now,
 * for one of its recipients, can be claimed. Same CLAIMED/SENT/FAILED rules as event claims.
 */
export const claimAlert = async (
  db: Db,
  input: { alertKey: string; recipientUserId: string },
  now: Date,
  logger?: Logger,
): Promise<z.infer<typeof ClaimDeliveryResponse>> => {
  const alert = (await dueAlerts(db, now, logger)).find((a) => a.alert_key === input.alertKey);
  const already = await db.notificationDelivery.findUnique({
    where: {
      deliveryKey_recipient_channel: {
        deliveryKey: input.alertKey,
        recipient: input.recipientUserId,
        channel: 'EMAIL',
      },
    },
    select: { status: true },
  });
  if (already?.status === 'SENT') return { status: 'already_sent' };
  const recipient = alert?.recipients.find((r) => r.user_id === input.recipientUserId);
  if (!alert || !recipient) throw new AppError('NOT_FOUND');

  const key = {
    deliveryKey: input.alertKey,
    recipient: recipient.user_id,
    channel: 'EMAIL',
  } as const;
  await db.notificationDelivery.createMany({
    data: [{ ...key, claimedAt: now }],
    skipDuplicates: true,
  });
  await db.notificationDelivery.updateMany({
    where: {
      ...key,
      OR: [
        { status: 'FAILED' },
        { status: 'CLAIMED', claimedAt: { lt: new Date(now.getTime() - CLAIM_LEASE_MS) } },
      ],
    },
    data: { status: 'CLAIMED', claimedAt: now, lastError: null, completedAt: null },
  });
  const delivery = await db.notificationDelivery.findUniqueOrThrow({
    where: { deliveryKey_recipient_channel: key },
    select: { id: true, status: true, claimedAt: true },
  });
  if (delivery.status === 'SENT') return { status: 'already_sent' };
  if (delivery.claimedAt.getTime() !== now.getTime()) throw new AppError('STATE_CONFLICT');
  return ClaimDeliveryResponse.parse({
    status: 'claimed',
    delivery_id: delivery.id,
    recipient: { name: recipient.name, email: recipient.email },
    alert: { alert_key: alert.alert_key, type: alert.type, summary: alert.summary },
  });
};

/** Aggregated figures of a closed period for WF-02 (§12.4: aggregates only, no personal data). */
export const periodReport = async (
  deps: { db: Db; logger: Logger },
  label: string,
  now: Date,
): Promise<z.infer<typeof PeriodReportResponse>> => {
  let period;
  try {
    period = periodFromLabel(label, await reportScheduleFrom(deps.db, deps.logger));
  } catch {
    throw new AppError('NOT_FOUND');
  }
  if (period.to.getTime() > now.getTime()) throw new AppError('STATE_CONFLICT');
  const summary = await periodSummary(deps, { from: period.from, to: period.to }, now);
  const projects = await deps.db.project.findMany({
    where: { id: { in: summary.byProject.map((p) => p.projectId) } },
    select: { id: true, code: true },
  });
  const codes = new Map(projects.map((p) => [p.id, p.code]));
  return PeriodReportResponse.parse({
    period: label,
    generated_at: now.toISOString(),
    by_status: summary.byStatus.map((s) => ({
      status: s.status,
      count: s.count,
      total_amount: s.totalAmount,
    })),
    by_project: summary.byProject.map((p) => ({
      project_code: codes.get(p.projectId) ?? 'غير معروف',
      count: p.count,
      total_amount: p.totalAmount,
    })),
    average_approval_hours: summary.averageApprovalHours,
    overdue_steps: summary.overdueSteps,
    budget_exceeded_count: summary.budgetExceededCount,
    quote_exception_count: summary.quoteExceptionCount,
  });
};

/** Records a workflow failure from WF-04 once (unique workflow + execution) and tells Admins in-app. */
export const recordWorkflowFailure = async (
  db: Db,
  input: z.infer<typeof WorkflowFailureRequest>,
  now: Date,
): Promise<'recorded' | 'duplicate'> =>
  withTransaction(db, async (tx) => {
    const { count } = await tx.workflowFailure.createMany({
      data: [
        {
          workflowName: input.workflow_name,
          executionId: input.execution_id,
          failedNode: input.failed_node,
          errorMessage: input.error_message,
          occurredAt: new Date(input.occurred_at),
        },
      ],
      skipDuplicates: true,
    });
    if (count === 0) return 'duplicate';
    await notifyUsers(tx, await activeUsersWithRoles(tx, ['ADMIN']), {
      type: 'integration.workflow_failed',
      title: `فشل تنفيذ ${input.workflow_name} في n8n. راجع شاشة التكامل.`,
      link: '/admin/integration',
      priority: 'URGENT',
      now,
    });
    return 'recorded';
  });
