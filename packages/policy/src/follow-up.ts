// Overdue steps, reminders, escalation and delegation-expiry notices (§12.3, §7.5; D-12, ND-14,
// ND-15, ND-40). These are business rules evaluated by the backend scheduler (N2); the scheduler
// passes the current instant explicitly and records what it has already sent.
//
// - A pending step is overdue after CFG-04 business days from its arrival.
// - Reminder 1 is due when the step becomes overdue; reminder k+1 is due CFG-05 business days later.
// - After CFG-05 reminders without a decision, one single escalation to CFG-06 is due, one reminder
//   interval after the last of those reminders.
// - Escalation is a notification only: it never transfers authority, skips the step or changes the
//   approver.
// - Priority has no input here on purpose: it never changes these durations (D-12, ND-40).
import { IsoDateTime, StepStatus } from '@naqsh/contracts';
import { z } from 'zod';

import { addBusinessDays, HOUR_MS } from './calendar.js';
import { DelegationFacts } from './delegation.js';
import { parseInput } from './errors.js';
import { settingsSlice } from './settings.js';

const iso = (ms: number) => new Date(ms).toISOString();

const StepFollowUpInput = z.strictObject({
  stepStatus: StepStatus,
  /** When the step became PENDING (waiting_since). */
  assignedAt: IsoDateTime,
  /** Reminders already sent for this step. */
  remindersSent: z.number().int().min(0),
  /** Whether the single escalation was already sent. */
  escalated: z.boolean(),
  now: IsoDateTime,
  settings: settingsSlice(
    'CFG-04.overdue_business_days',
    'CFG-04.work_days',
    'CFG-04.holidays',
    'CFG-05.reminder_interval_business_days',
    'CFG-05.reminders_before_escalation',
    'CFG-06',
  ),
});
export type StepFollowUpInput = z.input<typeof StepFollowUpInput>;

export interface StepFollowUp {
  /** False for steps that are not pending: nothing is ever due for them. */
  applicable: boolean;
  overdue: boolean;
  overdueAt: string;
  /** The next reminder (number and due time); due when `reminderDue`. */
  nextReminder: { reminderNo: number; dueAt: string };
  reminderDue: boolean;
  escalationDueAt: string;
  escalationDue: boolean;
  /** CFG-06; informational recipient of the escalation. */
  escalationRecipientRole: string;
  /** Wall-clock hours since arrival (event field `waiting_hours`). */
  waitingHours: number;
}

export function evaluateStepFollowUp(input: StepFollowUpInput): StepFollowUp {
  const p = parseInput('evaluateStepFollowUp', StepFollowUpInput, input);
  const s = p.settings;
  const calendar = { workDays: s['CFG-04.work_days'], holidays: s['CFG-04.holidays'] };
  const assigned = Date.parse(p.assignedAt);
  const now = Date.parse(p.now);
  const interval = s['CFG-05.reminder_interval_business_days'];
  const threshold = s['CFG-05.reminders_before_escalation'];

  const overdueAt = addBusinessDays(assigned, s['CFG-04.overdue_business_days'], calendar);
  const reminderNo = p.remindersSent + 1;
  const reminderDueAt = addBusinessDays(overdueAt, (reminderNo - 1) * interval, calendar);
  const escalationDueAt = addBusinessDays(overdueAt, threshold * interval, calendar);

  const applicable = p.stepStatus === 'PENDING';
  return {
    applicable,
    overdue: applicable && now >= overdueAt,
    overdueAt: iso(overdueAt),
    nextReminder: { reminderNo, dueAt: iso(reminderDueAt) },
    reminderDue: applicable && now >= reminderDueAt,
    escalationDueAt: iso(escalationDueAt),
    escalationDue:
      applicable && !p.escalated && p.remindersSent >= threshold && now >= escalationDueAt,
    escalationRecipientRole: s['CFG-06'],
    waitingHours: Math.max(0, now - assigned) / HOUR_MS,
  };
}

// ---------------------------------------------------------------------------------------------
// Delegation expiry notices (§7.5 "before the end", CFG-07; events delegation.expiring_soon and
// delegation.ended with ended_reason EXPIRED). Expiry itself needs no job: validity is computed at
// each decision; these only drive notifications.

const ExpiryInput = z.strictObject({
  delegation: DelegationFacts,
  warningSent: z.boolean(),
  expiredNoticeSent: z.boolean(),
  now: IsoDateTime,
  settings: settingsSlice('CFG-07.expiry_warning_hours'),
});
export type DelegationExpiryInput = z.input<typeof ExpiryInput>;

export interface DelegationExpiry {
  warningAt: string;
  expiringSoonDue: boolean;
  expiredDue: boolean;
}

export function evaluateDelegationExpiry(input: DelegationExpiryInput): DelegationExpiry {
  const { delegation, warningSent, expiredNoticeSent, now, settings } = parseInput(
    'evaluateDelegationExpiry',
    ExpiryInput,
    input,
  );
  const nowMs = Date.parse(now);
  const endsAt = Date.parse(delegation.endsAt);
  const warningAt = endsAt - settings['CFG-07.expiry_warning_hours'] * HOUR_MS;
  const approved = delegation.status === 'APPROVED';
  return {
    warningAt: iso(warningAt),
    expiringSoonDue: approved && !warningSent && nowMs >= warningAt && nowMs < endsAt,
    expiredDue: approved && !expiredNoticeSent && nowMs >= endsAt,
  };
}
