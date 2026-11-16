// Allowed state transitions (§6.1, §6.2, §7.1, §7.5; D-03, D-04, D-05, D-07, D-10, ND-01).
// Step-up re-authentication is not repeated here: it is part of the F1 permission catalog (§14.3).
import { Authority, RequestStatus, Role, StepStatus } from '@naqsh/contracts';
import { z } from 'zod';

import type { ChainStep } from './approval-chain.js';
import { parseInput } from './errors.js';
import { isBlank } from './util.js';

type Status = z.infer<typeof RequestStatus>;

// ---------------------------------------------------------------------------------------------
// Purchase request

export type RequestAction =
  'SUBMIT' | 'WITHDRAW' | 'CANCEL' | 'REJECT' | 'APPROVE_FINAL' | 'CANCEL_AFTER_APPROVAL';

/** Who may perform the action. STEP_APPROVER is decided by evaluateStepDecision, not here. */
export type TransitionActor = 'REQUESTER' | 'STEP_APPROVER' | 'FINANCE_OR_SENIOR_MANAGEMENT';

export interface RequestTransitionRule {
  from: readonly Status[];
  to: Status;
  actor: TransitionActor;
  reasonRequired: boolean;
}

/** The §6.1 state diagram and the §6.2 action table. */
export const REQUEST_TRANSITIONS: Readonly<Record<RequestAction, RequestTransitionRule>> =
  Object.freeze({
    // Submit opens Cycle N; resubmitting a rejected request keeps its number and opens Cycle N+1.
    SUBMIT: {
      from: ['DRAFT', 'REJECTED'],
      to: 'PENDING_APPROVAL',
      actor: 'REQUESTER',
      reasonRequired: false,
    },
    // Withdraw for editing: the cycle closes as WITHDRAWN with its decisions kept (D-03).
    WITHDRAW: {
      from: ['PENDING_APPROVAL'],
      to: 'DRAFT',
      actor: 'REQUESTER',
      reasonRequired: false,
    },
    CANCEL: {
      from: ['DRAFT', 'REJECTED', 'PENDING_APPROVAL'],
      to: 'CANCELLED',
      actor: 'REQUESTER',
      reasonRequired: true,
    },
    // Rejection needs a reason (D-05).
    REJECT: {
      from: ['PENDING_APPROVAL'],
      to: 'REJECTED',
      actor: 'STEP_APPROVER',
      reasonRequired: true,
    },
    APPROVE_FINAL: {
      from: ['PENDING_APPROVAL'],
      to: 'APPROVED',
      actor: 'STEP_APPROVER',
      reasonRequired: false,
    },
    // Post-approval cancel by FINANCE_MANAGER or SENIOR_MANAGEMENT, with a reason (D-10, ND-01).
    CANCEL_AFTER_APPROVAL: {
      from: ['APPROVED'],
      to: 'CANCELLED',
      actor: 'FINANCE_OR_SENIOR_MANAGEMENT',
      reasonRequired: true,
    },
  });

export type CycleEffect =
  | 'OPEN_NEW_CYCLE'
  | 'CLOSE_WITHDRAWN'
  | 'CLOSE_CANCELLED'
  | 'CLOSE_REJECTED'
  | 'CLOSE_APPROVED'
  | 'NONE';

export type TransitionViolation = 'INVALID_TRANSITION' | 'ACTOR_NOT_ALLOWED' | 'REASON_REQUIRED';

const TransitionInput = z.strictObject({
  from: RequestStatus,
  action: z.enum([
    'SUBMIT',
    'WITHDRAW',
    'CANCEL',
    'REJECT',
    'APPROVE_FINAL',
    'CANCEL_AFTER_APPROVAL',
  ]),
  actor: z.strictObject({ isRequester: z.boolean(), roles: z.array(Role) }),
  reason: z.string().nullable().optional(),
});
export type RequestTransitionInput = z.input<typeof TransitionInput>;

export interface RequestTransitionResult {
  allowed: boolean;
  violations: TransitionViolation[];
  /** Target status when the transition exists from `from`; null otherwise. */
  to: Status | null;
  /** What happens to the approval cycle (§7.1). */
  cycleEffect: CycleEffect;
}

function cycleEffectOf(action: RequestAction, from: Status): CycleEffect {
  switch (action) {
    case 'SUBMIT':
      return 'OPEN_NEW_CYCLE';
    case 'WITHDRAW':
      return 'CLOSE_WITHDRAWN';
    case 'CANCEL':
      return from === 'PENDING_APPROVAL' ? 'CLOSE_CANCELLED' : 'NONE';
    case 'REJECT':
      return 'CLOSE_REJECTED';
    case 'APPROVE_FINAL':
      return 'CLOSE_APPROVED';
    case 'CANCEL_AFTER_APPROVAL':
      // The approved cycle stays closed as APPROVED; its record is kept in full (D-10).
      return 'NONE';
  }
}

export function evaluateRequestTransition(input: RequestTransitionInput): RequestTransitionResult {
  const { from, action, actor, reason } = parseInput(
    'evaluateRequestTransition',
    TransitionInput,
    input,
  );
  const rule = REQUEST_TRANSITIONS[action];
  if (!rule.from.includes(from)) {
    return { allowed: false, violations: ['INVALID_TRANSITION'], to: null, cycleEffect: 'NONE' };
  }
  const violations: TransitionViolation[] = [];
  const actorOk =
    rule.actor === 'STEP_APPROVER' ||
    (rule.actor === 'REQUESTER' && actor.isRequester) ||
    (rule.actor === 'FINANCE_OR_SENIOR_MANAGEMENT' &&
      (actor.roles.includes('FINANCE_MANAGER') || actor.roles.includes('SENIOR_MANAGEMENT')));
  if (!actorOk) violations.push('ACTOR_NOT_ALLOWED');
  if (rule.reasonRequired && isBlank(reason)) violations.push('REASON_REQUIRED');
  return {
    allowed: violations.length === 0,
    violations,
    to: rule.to,
    cycleEffect: cycleEffectOf(action, from),
  };
}

/**
 * Direct edits only in DRAFT and REJECTED (§6.2). PENDING_APPROVAL needs Withdraw for Editing first;
 * APPROVED is never edited (a new request `supersedes` it, D-04); CANCELLED is final (D-07).
 */
export function isRequestEditable(status: Status): boolean {
  const parsed = parseInput('isRequestEditable', RequestStatus, status);
  return parsed === 'DRAFT' || parsed === 'REJECTED';
}

// ---------------------------------------------------------------------------------------------
// Approval cycle and its steps (§7.1). Closed cycles are never changed.

export const CYCLE_TRANSITIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ACTIVE: ['APPROVED', 'REJECTED', 'WITHDRAWN', 'CANCELLED'],
  APPROVED: [],
  REJECTED: [],
  WITHDRAWN: [],
  CANCELLED: [],
});

/** §7.5 state diagram; expiry is computed, not a stored transition. */
export const DELEGATION_TRANSITIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  PENDING: ['APPROVED', 'REJECTED'],
  APPROVED: ['ENDED_EARLY'],
  REJECTED: [],
  ENDED_EARLY: [],
});

/** True when `to` is reachable from `from` in one of the tables above. */
export function isAllowedTransition(
  table: Readonly<Record<string, readonly string[]>>,
  from: string,
  to: string,
): boolean {
  // Own keys only: a state name such as "constructor" must not resolve to Object.prototype.
  const targets = Object.hasOwn(table, from) ? table[from] : undefined;
  return targets?.includes(to) === true;
}

export type StepState = z.infer<typeof StepStatus>;

export interface CycleStep {
  stepOrder: number;
  requiredAuthority: Authority;
  status: StepState;
}

/** Steps of a new cycle: the first is PENDING, the rest WAITING (statuses of F1). */
export function buildCycleSteps(
  chain: readonly Pick<ChainStep, 'stepOrder' | 'requiredAuthority'>[],
): CycleStep[] {
  return chain.map((s, i) => ({
    stepOrder: s.stepOrder,
    requiredAuthority: s.requiredAuthority,
    status: i === 0 ? 'PENDING' : 'WAITING',
  }));
}

const StepsSchema = z
  .array(
    z.strictObject({
      stepOrder: z.number().int().min(1),
      requiredAuthority: Authority,
      status: StepStatus,
    }),
  )
  .min(1);

const DecisionInput = z.strictObject({
  steps: StepsSchema,
  decision: z.enum(['APPROVED', 'REJECTED']),
});

export interface CycleOutcome {
  steps: CycleStep[];
  cycleStatus: 'ACTIVE' | 'APPROVED' | 'REJECTED';
  requestStatus: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  /** The step that becomes PENDING next, or null when the cycle closed. */
  nextStepOrder: number | null;
}

/**
 * Applies a permitted decision to the current PENDING step. Approval moves to the next step in
 * order; the last approval closes the cycle and approves the request. A rejection closes the cycle,
 * closes the waiting steps and rejects the request. Steps are never skipped.
 */
export function applyStepDecision(input: z.input<typeof DecisionInput>): CycleOutcome {
  const { steps, decision } = parseInput('applyStepDecision', DecisionInput, input);
  const ordered = [...steps].sort((a, b) => a.stepOrder - b.stepOrder);
  const current = ordered.findIndex((s) => s.status === 'PENDING');
  if (current === -1) {
    throw new RangeError('applyStepDecision: the cycle has no PENDING step');
  }

  if (decision === 'REJECTED') {
    return {
      steps: ordered.map((s, i) => ({
        ...s,
        status: i === current ? 'REJECTED' : s.status === 'WAITING' ? 'CLOSED' : s.status,
      })),
      cycleStatus: 'REJECTED',
      requestStatus: 'REJECTED',
      nextStepOrder: null,
    };
  }

  const next = ordered[current + 1];
  return {
    steps: ordered.map((s, i) => ({
      ...s,
      status: i === current ? 'APPROVED' : i === current + 1 ? 'PENDING' : s.status,
    })),
    cycleStatus: next === undefined ? 'APPROVED' : 'ACTIVE',
    requestStatus: next === undefined ? 'APPROVED' : 'PENDING_APPROVAL',
    nextStepOrder: next === undefined ? null : next.stepOrder,
  };
}

const CloseInput = z.strictObject({
  steps: StepsSchema,
  closeAs: z.enum(['WITHDRAWN', 'CANCELLED']),
});

/** Withdraw or cancel during approval: open steps become CLOSED, decisions are kept (D-03). */
export function closeActiveCycle(input: z.input<typeof CloseInput>): {
  steps: CycleStep[];
  cycleStatus: 'WITHDRAWN' | 'CANCELLED';
} {
  const { steps, closeAs } = parseInput('closeActiveCycle', CloseInput, input);
  return {
    steps: [...steps]
      .sort((a, b) => a.stepOrder - b.stepOrder)
      .map((s) => ({
        ...s,
        status: s.status === 'PENDING' || s.status === 'WAITING' ? 'CLOSED' : s.status,
      })),
    cycleStatus: closeAs,
  };
}
