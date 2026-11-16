// Delegation rules (§7.3, §7.5; D-15, D-16, D-17, D-19, D-20, ND-08).
//
// A delegation is written, time-boxed, approved and notified. Its validity is computed at the
// moment of each decision (`starts_at ≤ at < ends_at`, approved, not ended early), never by a
// scheduled job. The principal keeps their authority while a delegation runs (shared authority).
import { Authority, DelegationStatus, IsoDateTime, Money, Role, Uuid } from '@naqsh/contracts';
import { z } from 'zod';

import { DAY_MS } from './calendar.js';
import { parseInput } from './errors.js';
import { settingsSlice } from './settings.js';
import { isBlank } from './util.js';

/** The delegation facts every rule needs (a projection of the `delegations` row). */
export const DelegationFacts = z
  .strictObject({
    id: Uuid,
    delegatorId: Uuid,
    delegateId: Uuid,
    authority: Authority,
    /** Projects of a PM delegation; empty for FINANCE and CEO (§7.5). */
    projectIds: z.array(Uuid),
    /** Optional cap on the request amount (VAT-inclusive). */
    maxAmount: Money.nullable(),
    status: DelegationStatus,
    startsAt: IsoDateTime,
    endsAt: IsoDateTime,
  })
  .refine((d) => Date.parse(d.endsAt) > Date.parse(d.startsAt), {
    message: 'ends_at must be after starts_at',
    path: ['endsAt'],
  });
export type DelegationFacts = z.input<typeof DelegationFacts>;

/** Effective at `at`: approved, not ended early, and `startsAt ≤ at < endsAt` (§7.5). */
export function isEffectiveAt(d: z.output<typeof DelegationFacts>, atMs: number): boolean {
  return d.status === 'APPROVED' && Date.parse(d.startsAt) <= atMs && atMs < Date.parse(d.endsAt);
}

const EffectiveInput = z.strictObject({ delegation: DelegationFacts, at: IsoDateTime });

/** Delegation validity at an explicit instant (scenarios 9 and 10). */
export function isDelegationEffective(input: z.input<typeof EffectiveInput>): boolean {
  const { delegation, at } = parseInput('isDelegationEffective', EffectiveInput, input);
  return isEffectiveAt(delegation, Date.parse(at));
}

// ---------------------------------------------------------------------------------------------
// Creating a delegation (D-17, D-19, ND-08)

export type DelegationViolation =
  | 'SELF_DELEGATION'
  | 'END_NOT_AFTER_START'
  | 'DURATION_EXCEEDS_MAXIMUM'
  | 'SIGNED_DOCUMENT_REQUIRED'
  | 'PM_DELEGATION_REQUIRES_PROJECTS'
  | 'PROJECTS_ONLY_FOR_PM_DELEGATION'
  | 'OVERLAPS_APPROVED_DELEGATION';

const ProposalInput = z.strictObject({
  delegation: z.strictObject({
    /** The id of the row being approved, so it is not compared with itself; null when new. */
    id: Uuid.nullable(),
    delegatorId: Uuid,
    delegateId: Uuid,
    authority: Authority,
    projectIds: z.array(Uuid),
    maxAmount: Money.nullable(),
    startsAt: IsoDateTime,
    endsAt: IsoDateTime,
    hasSignedDocument: z.boolean(),
  }),
  /** Other delegations to check for overlap (any status; only APPROVED ones count). */
  existing: z.array(DelegationFacts),
  settings: settingsSlice('CFG-07.max_duration_days'),
});
export type DelegationProposalInput = z.input<typeof ProposalInput>;

export interface DelegationValidation {
  valid: boolean;
  violations: DelegationViolation[];
  /** Ids of approved delegations that overlap in time for the same authority (and project). */
  overlappingDelegationIds: string[];
}

/**
 * Two approved delegations for the same authority — and, for PM, a shared project — must not
 * overlap in time (§7.5). Intervals are half-open: one may start exactly when the other ends.
 */
function overlaps(
  a: { authority: string; projectIds: readonly string[]; startsAt: string; endsAt: string },
  b: { authority: string; projectIds: readonly string[]; startsAt: string; endsAt: string },
): boolean {
  if (a.authority !== b.authority) return false;
  if (a.authority === 'PM' && !a.projectIds.some((p) => b.projectIds.includes(p))) return false;
  return (
    Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt)
  );
}

/**
 * Validates a delegation when it is requested and again when it is approved (C2). Mandatory fields
 * that are plain data (dates, notification time) are enforced by the F1 contracts and schema.
 */
export function validateDelegation(input: DelegationProposalInput): DelegationValidation {
  const {
    delegation: d,
    existing,
    settings,
  } = parseInput('validateDelegation', ProposalInput, input);
  const violations: DelegationViolation[] = [];
  const start = Date.parse(d.startsAt);
  const end = Date.parse(d.endsAt);

  if (d.delegatorId === d.delegateId) violations.push('SELF_DELEGATION');
  if (end <= start) {
    violations.push('END_NOT_AFTER_START');
  } else if (end - start > settings['CFG-07.max_duration_days'] * DAY_MS) {
    violations.push('DURATION_EXCEEDS_MAXIMUM');
  }
  if (!d.hasSignedDocument) violations.push('SIGNED_DOCUMENT_REQUIRED');
  if (d.authority === 'PM' && d.projectIds.length === 0)
    violations.push('PM_DELEGATION_REQUIRES_PROJECTS');
  if (d.authority !== 'PM' && d.projectIds.length > 0)
    violations.push('PROJECTS_ONLY_FOR_PM_DELEGATION');

  const overlappingDelegationIds = existing
    .filter((other) => other.id !== d.id && other.status === 'APPROVED' && overlaps(d, other))
    .map((other) => other.id)
    .sort();
  if (overlappingDelegationIds.length > 0) violations.push('OVERLAPS_APPROVED_DELEGATION');

  return { valid: violations.length === 0, violations, overlappingDelegationIds };
}

// ---------------------------------------------------------------------------------------------
// Approving, rejecting and ending early (D-15, D-20)

export type DelegationActionViolation =
  | 'NOT_SENIOR_MANAGEMENT'
  | 'APPROVER_IS_DELEGATE'
  | 'NOT_DELEGATOR_OR_SENIOR_MANAGEMENT'
  | 'INVALID_STATUS'
  | 'ALREADY_EXPIRED'
  | 'REASON_REQUIRED';

export interface DelegationActionResult {
  allowed: boolean;
  violations: DelegationActionViolation[];
}

const Actor = z.strictObject({ userId: Uuid, roles: z.array(Role) });

const ApproveInput = z.strictObject({
  actor: Actor,
  delegation: DelegationFacts,
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().nullable().optional(),
});

/**
 * A pending delegation is approved or rejected by a SENIOR_MANAGEMENT member who is not the delegate
 * (D-15). A rejection needs a reason (§7.5 state diagram). Overlap and duration are re-checked
 * with validateDelegation at approval time.
 */
export function evaluateDelegationApproval(
  input: z.input<typeof ApproveInput>,
): DelegationActionResult {
  const { actor, delegation, decision, reason } = parseInput(
    'evaluateDelegationApproval',
    ApproveInput,
    input,
  );
  const violations: DelegationActionViolation[] = [];
  if (!actor.roles.includes('SENIOR_MANAGEMENT')) violations.push('NOT_SENIOR_MANAGEMENT');
  if (actor.userId === delegation.delegateId) violations.push('APPROVER_IS_DELEGATE');
  if (delegation.status !== 'PENDING') violations.push('INVALID_STATUS');
  if (decision === 'REJECT' && isBlank(reason)) violations.push('REASON_REQUIRED');
  return { allowed: violations.length === 0, violations };
}

const EndEarlyInput = z.strictObject({
  actor: Actor,
  delegation: DelegationFacts,
  reason: z.string().nullable().optional(),
  at: IsoDateTime,
});

/**
 * Early termination by the delegator or SENIOR_MANAGEMENT, with a reason and the time (D-20). It
 * applies to an approved delegation that has not reached `ends_at` yet; the delegate loses the
 * authority immediately because validity is computed per decision.
 */
export function evaluateEndDelegationEarly(
  input: z.input<typeof EndEarlyInput>,
): DelegationActionResult {
  const { actor, delegation, reason, at } = parseInput(
    'evaluateEndDelegationEarly',
    EndEarlyInput,
    input,
  );
  const violations: DelegationActionViolation[] = [];
  if (actor.userId !== delegation.delegatorId && !actor.roles.includes('SENIOR_MANAGEMENT')) {
    violations.push('NOT_DELEGATOR_OR_SENIOR_MANAGEMENT');
  }
  if (delegation.status !== 'APPROVED') {
    violations.push('INVALID_STATUS');
  } else if (Date.parse(at) >= Date.parse(delegation.endsAt)) {
    violations.push('ALREADY_EXPIRED');
  }
  if (isBlank(reason)) violations.push('REASON_REQUIRED');
  return { allowed: violations.length === 0, violations };
}
