// N2 scheduled generators for approval follow-up and delegation expiry (§12.2, §12.3, §7.5;
// D-12, ND-14). Business rules come from @naqsh/policy (F5); this file only gathers facts, asks
// the policy, and writes outbox events in a transaction. The events then go through WF-01 like any
// other, so they get the same signing, claim dedup and retries (§12.2).
//
// Duplicate prevention: every event has a deterministic idempotency key with a unique constraint
//   approval.reminder_due:{stepId}:{n}   approval.step_escalated:{stepId}
//   delegation.expiring_soon:{id}        delegation.ended:{id}:EXPIRED
// and "already sent" is read back from those keys, so a rerun (or two instances) writes nothing new.
//
// Escalation is a notification only: nothing here changes a step, a request or an approver.
import type { Authority, Role } from '@naqsh/contracts';
import {
  type DelegationFacts,
  determineEligibleApprovers,
  evaluateDelegationExpiry,
  evaluateStepFollowUp,
} from '@naqsh/policy';

import {
  appUrl,
  type Config,
  type Db,
  enqueueEvent,
  eventRecipientsWithRoles,
  getSettings,
  type JobDefinition,
  type Logger,
  withTransaction,
} from '../../../core/index.js';

export const FOLLOW_UP_INTERVAL_MS = 15 * 60_000;
const DAY_MS = 24 * 3_600_000;

export const STEP_LABELS: Readonly<Record<Authority, string>> = {
  PM: 'مدير المشروع',
  FINANCE: 'المدير المالي',
  CEO: 'الرئيس التنفيذي',
  DEPUTY_CEO: 'نائب الرئيس التنفيذي',
};
const PRINCIPAL_ROLE: Readonly<Record<Exclude<Authority, 'PM'>, Role>> = {
  FINANCE: 'FINANCE_MANAGER',
  CEO: 'CEO',
  DEPUTY_CEO: 'DEPUTY_CEO',
};

export interface FollowUpDeps {
  readonly db: Db;
  readonly logger: Logger;
  readonly config: Pick<Config, 'APP_ORIGINS'>;
}

export interface FollowUpResult {
  readonly reminders: number;
  readonly escalations: number;
  readonly expiringSoon: number;
  readonly expired: number;
}

const keysWithPrefix = async (db: Db, prefix: string) =>
  (
    await db.outboxEvent.findMany({
      where: { idempotencyKey: { startsWith: prefix } },
      select: { idempotencyKey: true },
    })
  ).map((e) => e.idempotencyKey);

/** Highest reminder number already written for a step (0 = none). */
const remindersSentFor = async (db: Db, stepId: string) =>
  Math.max(
    0,
    ...(await keysWithPrefix(db, `approval.reminder_due:${stepId}:`)).map((k) =>
      Number(k.slice(k.lastIndexOf(':') + 1)),
    ),
  );

const delegationFacts = async (db: Db, authority: Authority): Promise<DelegationFacts[]> =>
  (
    await db.delegation.findMany({
      where: { authority, status: 'APPROVED' },
      select: {
        id: true,
        delegatorId: true,
        delegateId: true,
        authority: true,
        maxAmount: true,
        status: true,
        startsAt: true,
        endsAt: true,
        projects: { select: { projectId: true } },
      },
    })
  ).map((d) => ({
    id: d.id,
    delegatorId: d.delegatorId,
    delegateId: d.delegateId,
    authority: d.authority,
    projectIds: d.projects.map((p) => p.projectId),
    maxAmount: d.maxAmount?.toFixed(2) ?? null,
    status: d.status,
    startsAt: d.startsAt.toISOString(),
    endsAt: d.endsAt.toISOString(),
  }));

const activeUsers = async (db: Db, ids: readonly string[]) =>
  db.user.findMany({
    where: { id: { in: [...ids] }, status: 'ACTIVE' },
    select: { id: true, fullName: true, email: true },
    orderBy: { id: 'asc' },
  });

/** Reminders and the single escalation for every pending step of an active cycle. */
export const generateStepFollowUps = async (
  deps: FollowUpDeps,
  now: Date,
): Promise<{ reminders: number; escalations: number }> => {
  const { db } = deps;
  const settings = await getSettings(
    db,
    [
      'CFG-04.overdue_business_days',
      'CFG-04.work_days',
      'CFG-04.holidays',
      'CFG-05.reminder_interval_business_days',
      'CFG-05.reminders_before_escalation',
      'CFG-06',
    ],
    deps.logger,
  );
  const steps = await db.approvalStep.findMany({
    where: { status: 'PENDING', assignedAt: { not: null }, cycle: { status: 'ACTIVE' } },
    select: {
      id: true,
      requiredAuthority: true,
      assignedAt: true,
      cycle: {
        select: {
          request: {
            select: {
              requestNo: true,
              projectId: true,
              requesterId: true,
              totalAmount: true,
              project: { select: { primaryPmId: true } },
            },
          },
        },
      },
    },
    orderBy: { id: 'asc' },
  });
  let reminders = 0;
  let escalations = 0;
  const delegationCache = new Map<Authority, DelegationFacts[]>();

  for (const step of steps) {
    const assignedAt = step.assignedAt;
    if (!assignedAt) continue;
    const request = step.cycle.request;
    let sent = await remindersSentFor(db, step.id);
    const escalated = (await keysWithPrefix(db, `approval.step_escalated:${step.id}`)).length > 0;
    const evaluate = (remindersSent: number) =>
      evaluateStepFollowUp({
        stepStatus: 'PENDING',
        assignedAt: assignedAt.toISOString(),
        remindersSent,
        escalated,
        now: now.toISOString(),
        settings,
      });

    // After downtime, skip straight to the latest reminder that is due (never a burst of old ones).
    let followUp = evaluate(sent);
    let dueNo: number | null = null;
    while (followUp.reminderDue) {
      dueNo = followUp.nextReminder.reminderNo;
      followUp = evaluate(dueNo);
    }
    const label = STEP_LABELS[step.requiredAuthority];
    const link = appUrl(deps.config.APP_ORIGINS, `/requests/${request.requestNo}`);

    if (dueNo !== null) {
      const authority = step.requiredAuthority;
      const principals =
        authority === 'PM'
          ? request.project.primaryPmId
            ? [request.project.primaryPmId]
            : []
          : (
              await db.user.findMany({
                where: { status: 'ACTIVE', roles: { some: { role: PRINCIPAL_ROLE[authority] } } },
                select: { id: true },
              })
            ).map((u) => u.id);
      if (!delegationCache.has(authority)) {
        delegationCache.set(authority, await delegationFacts(db, authority));
      }
      const eligible = determineEligibleApprovers({
        requesterId: request.requesterId,
        requiredAuthority: authority,
        projectId: request.projectId,
        totalAmount: request.totalAmount.toFixed(2),
        principalUserIds: principals,
        delegations: delegationCache.get(authority) ?? [],
        at: now.toISOString(),
      });
      const users = await activeUsers(
        db,
        eligible.eligible.map((c) => c.userId),
      );
      if (users.length > 0) {
        const created = await withTransaction(db, (tx) =>
          enqueueEvent(tx, {
            type: 'approval.reminder_due',
            data: {
              request_no: request.requestNo,
              step_label: label,
              waiting_since: assignedAt.toISOString(),
              reminder_no: dueNo,
            },
            recipients: users.map((u) => ({
              user_id: u.id,
              name: u.fullName,
              email: u.email,
              role_in_event: 'approver',
            })),
            idempotencyKey: `approval.reminder_due:${step.id}:${String(dueNo)}`,
            correlationId: `job_follow_up_${step.id}`,
            // A reminder that couldn't go out within a day is stale; the next one supersedes it.
            expiresAt: new Date(now.getTime() + DAY_MS),
            links: { primary: link },
            occurredAt: now,
          }),
        );
        if (created.created) reminders += 1;
        sent = dueNo;
      } else {
        // Nobody may decide: C1 raises request.blocked (NO_ELIGIBLE_APPROVER); nothing to remind.
        deps.logger.warn('overdue step has no eligible approver', { stepId: step.id });
      }
    }

    const escalation = evaluate(sent);
    if (escalation.escalationDue) {
      const recipients = await withTransaction(db, async (tx) => {
        const list = await eventRecipientsWithRoles(
          tx,
          [settings['CFG-06']],
          'escalation_recipient',
        );
        if (list.length === 0) return 0;
        const created = await enqueueEvent(tx, {
          type: 'approval.step_escalated',
          data: {
            request_no: request.requestNo,
            step_label: label,
            waiting_hours: Math.round(escalation.waitingHours * 10) / 10,
            escalation_level: 1,
          },
          recipients: list,
          idempotencyKey: `approval.step_escalated:${step.id}`,
          correlationId: `job_follow_up_${step.id}`,
          priority: 'urgent',
          links: { primary: link },
          occurredAt: now,
        });
        return created.created ? 1 : 0;
      });
      escalations += recipients;
    }
  }
  return { reminders, escalations };
};

/** `delegation.expiring_soon` and `delegation.ended` (EXPIRED) notices (§7.5, CFG-07). */
export const generateDelegationNotices = async (
  deps: FollowUpDeps,
  now: Date,
): Promise<{ expiringSoon: number; expired: number }> => {
  const { db } = deps;
  const settings = await getSettings(db, ['CFG-07.expiry_warning_hours'], deps.logger);
  const horizon = new Date(now.getTime() + settings['CFG-07.expiry_warning_hours'] * 3_600_000);
  const delegations = await db.delegation.findMany({
    where: {
      status: 'APPROVED',
      endedEarlyAt: null,
      // Ending within the warning window, or ended within the last week (catch-up after downtime).
      endsAt: { lte: horizon, gt: new Date(now.getTime() - 7 * DAY_MS) },
    },
    include: {
      projects: { select: { projectId: true } },
      delegator: { select: { id: true, fullName: true, email: true, status: true } },
      delegate: { select: { id: true, fullName: true, email: true, status: true } },
    },
    orderBy: { id: 'asc' },
  });
  let expiringSoon = 0;
  let expired = 0;
  for (const d of delegations) {
    const warningKey = `delegation.expiring_soon:${d.id}`;
    const endedKey = `delegation.ended:${d.id}:EXPIRED`;
    const existing = new Set(
      (
        await db.outboxEvent.findMany({
          where: { idempotencyKey: { in: [warningKey, endedKey] } },
          select: { idempotencyKey: true },
        })
      ).map((e) => e.idempotencyKey),
    );
    const result = evaluateDelegationExpiry({
      delegation: {
        id: d.id,
        delegatorId: d.delegatorId,
        delegateId: d.delegateId,
        authority: d.authority,
        projectIds: d.projects.map((p) => p.projectId),
        maxAmount: d.maxAmount?.toFixed(2) ?? null,
        status: d.status,
        startsAt: d.startsAt.toISOString(),
        endsAt: d.endsAt.toISOString(),
      },
      warningSent: existing.has(warningKey),
      expiredNoticeSent: existing.has(endedKey),
      now: now.toISOString(),
      settings,
    });
    const recipients = [
      { user: d.delegator, role: 'delegator' },
      { user: d.delegate, role: 'delegate' },
    ]
      .filter((r) => r.user.status === 'ACTIVE')
      .map((r) => ({
        user_id: r.user.id,
        name: r.user.fullName,
        email: r.user.email,
        role_in_event: r.role,
      }));
    if (recipients.length === 0) continue;
    const data = {
      delegation_id: d.id,
      authority: d.authority,
      starts_at: d.startsAt.toISOString(),
      ends_at: d.endsAt.toISOString(),
    };
    const link = appUrl(deps.config.APP_ORIGINS, '/delegations');
    if (result.expiringSoonDue) {
      const created = await withTransaction(db, (tx) =>
        enqueueEvent(tx, {
          type: 'delegation.expiring_soon',
          data: { ...data, ended_reason: null },
          recipients,
          idempotencyKey: warningKey,
          correlationId: `job_delegation_${d.id}`,
          expiresAt: d.endsAt,
          links: { primary: link },
          occurredAt: now,
        }),
      );
      if (created.created) expiringSoon += 1;
    }
    if (result.expiredDue) {
      const created = await withTransaction(db, (tx) =>
        enqueueEvent(tx, {
          type: 'delegation.ended',
          data: { ...data, ended_reason: 'EXPIRED' },
          recipients,
          idempotencyKey: endedKey,
          correlationId: `job_delegation_${d.id}`,
          links: { primary: link },
          occurredAt: now,
        }),
      );
      if (created.created) expired += 1;
    }
  }
  return { expiringSoon, expired };
};

export const followUpJob = (deps: FollowUpDeps): JobDefinition => ({
  name: 'notifications.follow-up',
  intervalMs: FOLLOW_UP_INTERVAL_MS,
  run: async ({ logger }) => {
    const now = new Date();
    const steps = await generateStepFollowUps({ ...deps, logger }, now);
    const delegations = await generateDelegationNotices({ ...deps, logger }, now);
    const result = { ...steps, ...delegations } satisfies FollowUpResult;
    if (Object.values(result).some((n) => n > 0)) logger.info('follow-up events written', result);
  },
});
