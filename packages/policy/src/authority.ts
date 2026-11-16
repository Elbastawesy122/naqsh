// Who may decide an approval step (§4.4, §7.3, §7.4; D-16, D-21, M-02, ND-02, ND-38, D-23, ND-39).
//
// - The requester never decides any step of their own request, as principal or as delegate.
// - Principal authority: PM → the project's primary manager; FINANCE → holders of FINANCE_MANAGER;
//   CEO → holders of CEO. The caller resolves those user ids (`principalUserIds`); DEPUTY_CEO and
//   the backup PM are never principals: they act only through an effective delegation (D-18, D-19).
// - Delegate authority: an effective delegation for the step's authority from a current principal,
//   covering the project (PM) and the amount (optional cap) (D-16, scenario 8).
// - The same person may decide several steps if they hold the authority of each (D-21); nothing here
//   compares steps with each other.
import {
  ApprovalDecision,
  Authority,
  IsoDateTime,
  Priority,
  StepStatus,
  SupplierStatus,
  Uuid,
} from '@naqsh/contracts';
import { z } from 'zod';

import { DelegationFacts, isEffectiveAt } from './delegation.js';
import { parseInput } from './errors.js';
import { compareStrings, isBlank } from './util.js';
import { PositiveMoney, toHalalas } from './money.js';

const AuthorityContext = z.strictObject({
  requesterId: Uuid,
  requiredAuthority: Authority,
  projectId: Uuid,
  /** VAT-inclusive request total of the cycle snapshot. */
  totalAmount: PositiveMoney,
  /** Users holding the principal authority for this step (resolved by the caller). */
  principalUserIds: z.array(Uuid),
  /** Candidate delegations (any status; only effective, matching ones count). */
  delegations: z.array(DelegationFacts),
  /** The decision instant (delegation validity is computed here, §7.5). */
  at: IsoDateTime,
});
export type AuthorityContext = z.input<typeof AuthorityContext>;
type ParsedContext = z.output<typeof AuthorityContext>;

export type Capacity =
  | { capacity: 'PRINCIPAL'; userId: string; actingForUserId: null; delegationId: null }
  | { capacity: 'DELEGATE'; userId: string; actingForUserId: string; delegationId: string };

export type AuthorityDenial = 'SELF_APPROVAL' | 'NO_AUTHORITY';

function delegationCovers(ctx: ParsedContext, d: z.output<typeof DelegationFacts>): boolean {
  return (
    d.authority === ctx.requiredAuthority &&
    isEffectiveAt(d, Date.parse(ctx.at)) &&
    // The delegate cannot exceed the principal's authority (D-16): the delegator must hold it now.
    ctx.principalUserIds.includes(d.delegatorId) &&
    (d.authority !== 'PM' || d.projectIds.includes(ctx.projectId)) &&
    (d.maxAmount === null || toHalalas(ctx.totalAmount) <= toHalalas(d.maxAmount))
  );
}

function capacityOf(ctx: ParsedContext, userId: string): Capacity | AuthorityDenial {
  if (userId === ctx.requesterId) return 'SELF_APPROVAL';
  if (ctx.principalUserIds.includes(userId)) {
    return { capacity: 'PRINCIPAL', userId, actingForUserId: null, delegationId: null };
  }
  // Deterministic choice if several delegations match (overlaps are prevented, but be explicit).
  const match = ctx.delegations
    .filter((d) => d.delegateId === userId && delegationCovers(ctx, d))
    .sort((a, b) => compareStrings(a.id, b.id))[0];
  if (match === undefined) return 'NO_AUTHORITY';
  return {
    capacity: 'DELEGATE',
    userId,
    actingForUserId: match.delegatorId,
    delegationId: match.id,
  };
}

const CapacityInput = AuthorityContext.extend({ actorId: Uuid });

export type CapacityResult =
  ({ allowed: true } & Capacity) | { allowed: false; denial: AuthorityDenial };

/**
 * The capacity in which `actorId` may decide the step, or why not. Principal capacity wins over a
 * delegation when the actor holds both.
 */
export function resolveDecisionCapacity(input: z.input<typeof CapacityInput>): CapacityResult {
  const { actorId, ...ctx } = parseInput('resolveDecisionCapacity', CapacityInput, input);
  const result = capacityOf(ctx, actorId);
  return typeof result === 'string'
    ? { allowed: false, denial: result }
    : { allowed: true, ...result };
}

export interface EligibleApprovers {
  eligible: Capacity[];
  /** True when the requester is a principal of this step and the decision moves to others (M-02). */
  requesterIsPrincipal: boolean;
  /**
   * NO_ELIGIBLE_APPROVER when nobody may decide: the step stays pending (never skipped) and Senior
   * Management is alerted to assign a substitute (ND-02, §6.5).
   */
  blockedReason: 'NO_ELIGIBLE_APPROVER' | null;
}

/** Everyone who may decide the step at `at`, sorted by user id. */
export function determineEligibleApprovers(input: AuthorityContext): EligibleApprovers {
  const ctx = parseInput('determineEligibleApprovers', AuthorityContext, input);
  const candidates = [
    ...new Set([...ctx.principalUserIds, ...ctx.delegations.map((d) => d.delegateId)]),
  ].sort();
  const eligible = candidates
    .map((userId) => capacityOf(ctx, userId))
    .filter((c): c is Capacity => typeof c !== 'string');
  return {
    eligible,
    requesterIsPrincipal: ctx.principalUserIds.includes(ctx.requesterId),
    blockedReason: eligible.length === 0 ? 'NO_ELIGIBLE_APPROVER' : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Step decision (§7.4 flowchart). Step-up MFA and the request `version` check are C1 infrastructure.

export type DecisionViolation =
  | 'STEP_NOT_PENDING'
  | 'SUPPLIER_NOT_ACTIVE'
  | AuthorityDenial
  | 'REJECTION_REASON_REQUIRED'
  | 'BUDGET_ACK_REQUIRED'
  | 'PRIORITY_DECISION_ONLY_IN_PM_STEP';

const DecisionInput = AuthorityContext.extend({
  actorId: Uuid,
  stepStatus: StepStatus,
  /** From the chain: the step must acknowledge a budget overrun explicitly (§5.3 item 4). */
  budgetExceptionAckRequired: z.boolean(),
  supplierStatus: SupplierStatus,
  decision: ApprovalDecision,
  comment: z.string().nullable().optional(),
  budgetExceptionAck: z.boolean().nullable().optional(),
  priorityDecision: Priority.nullable().optional(),
});
export type StepDecisionInput = z.input<typeof DecisionInput>;

export type StepDecisionResult =
  | ({ allowed: true; violations: [] } & Capacity)
  | { allowed: false; violations: DecisionViolation[] };

/**
 * Evaluates one approve/reject decision. All violations are reported, in the flowchart order.
 * A non-active supplier blocks approval and advancing, but rejection stays available (ND-39).
 */
export function evaluateStepDecision(input: StepDecisionInput): StepDecisionResult {
  const parsed = parseInput('evaluateStepDecision', DecisionInput, input);
  const { actorId, stepStatus, budgetExceptionAckRequired, supplierStatus, decision } = parsed;
  const violations: DecisionViolation[] = [];

  if (stepStatus !== 'PENDING') violations.push('STEP_NOT_PENDING');
  if (decision === 'APPROVED' && supplierStatus !== 'ACTIVE')
    violations.push('SUPPLIER_NOT_ACTIVE');
  const capacity = capacityOf(parsed, actorId);
  if (typeof capacity === 'string') violations.push(capacity);
  if (decision === 'REJECTED' && isBlank(parsed.comment)) {
    violations.push('REJECTION_REASON_REQUIRED');
  }
  if (decision === 'APPROVED' && budgetExceptionAckRequired && parsed.budgetExceptionAck !== true) {
    violations.push('BUDGET_ACK_REQUIRED');
  }
  if (parsed.priorityDecision != null && parsed.requiredAuthority !== 'PM') {
    violations.push('PRIORITY_DECISION_ONLY_IN_PM_STEP');
  }

  if (typeof capacity === 'string' || violations.length > 0) {
    return { allowed: false, violations };
  }
  return { allowed: true, violations: [], ...capacity };
}

// ---------------------------------------------------------------------------------------------
// Transparency indicator (ND-38)

const CycleDecisions = z.array(
  z.strictObject({
    stepOrder: z.number().int().min(1),
    decision: ApprovalDecision.nullable(),
    decidedBy: Uuid.nullable(),
  }),
);

/**
 * "Multi-step approval by the same person" (ND-38): users who approved two or more steps of one
 * cycle. Allowed by D-21; reported for transparency.
 */
export function findMultiStepApprovers(
  steps: z.input<typeof CycleDecisions>,
): { userId: string; stepOrders: number[] }[] {
  const parsed = parseInput('findMultiStepApprovers', CycleDecisions, steps);
  const byUser = new Map<string, number[]>();
  for (const step of parsed) {
    if (step.decision !== 'APPROVED' || step.decidedBy === null) continue;
    byUser.set(step.decidedBy, [...(byUser.get(step.decidedBy) ?? []), step.stepOrder]);
  }
  return [...byUser.entries()]
    .filter(([, orders]) => orders.length > 1)
    .map(([userId, orders]) => ({ userId, stepOrders: orders.sort((a, b) => a - b) }))
    .sort((a, b) => compareStrings(a.userId, b.userId));
}
