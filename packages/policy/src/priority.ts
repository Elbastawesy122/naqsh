// Priority (§6.4; D-11, D-12, ND-03, ND-40). URGENT, then NORMAL, then LOW. Priority only orders
// approver inboxes and lists: it never changes the chain, reminders, escalation or any SLA.
// The requester proposes (a reason for URGENT is enforced by the F1 contracts and a CHECK); only the
// PM step, or its valid delegate, decides it, without restarting the cycle (evaluateStepDecision
// rejects a priority decision on any other step). Declining the proposal does not reject the
// request: the priority returns to NORMAL.
import { IsoDateTime, Priority, PRIORITY_ORDER } from '@naqsh/contracts';
import { z } from 'zod';

import { parseInput } from './errors.js';

/** The priority a request returns to when the PM declines the proposed one (§6.4). */
export const DECLINED_PRIORITY: Priority = 'NORMAL';

const rank = (p: Priority) => PRIORITY_ORDER.indexOf(p);

/** Negative when `a` is shown before `b`. */
export function comparePriority(a: Priority, b: Priority): number {
  return (
    rank(parseInput('comparePriority', Priority, a)) -
    rank(parseInput('comparePriority', Priority, b))
  );
}

const InboxItems = z.array(z.looseObject({ priority: Priority, waitingSince: IsoDateTime }));

/**
 * Inbox order: priority first, then the oldest waiting step; ties keep their input order.
 * Returns a new array; the input is not modified.
 */
export function sortByPriority<T extends { priority: Priority; waitingSince: string }>(
  items: readonly T[],
): T[] {
  parseInput('sortByPriority', InboxItems, items);
  return [...items].sort(
    (a, b) =>
      rank(a.priority) - rank(b.priority) ||
      Date.parse(a.waitingSince) - Date.parse(b.waitingSince),
  );
}
