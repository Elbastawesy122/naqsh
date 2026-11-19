import { determineApprovalChain } from '../approval-chain.js';
import { PolicyInputError } from '../errors.js';
import { FIN_POL_007_V2_0 } from '../policy-version.js';
import {
  applyStepDecision,
  buildCycleSteps,
  closeActiveCycle,
  CYCLE_TRANSITIONS,
  DELEGATION_TRANSITIONS,
  evaluateRequestTransition,
  isAllowedTransition,
  isRequestEditable,
  type CycleStep,
  type RequestAction,
} from '../transitions.js';

const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
const ACTIONS: RequestAction[] = [
  'SUBMIT',
  'WITHDRAW',
  'CANCEL',
  'REJECT',
  'APPROVE_FINAL',
  'CANCEL_AFTER_APPROVAL',
];

/** Expected target per (from, action) from the §6.1 diagram and §6.2 table; absent = not allowed. */
const EXPECTED: Record<string, string> = {
  'DRAFT/SUBMIT': 'PENDING_APPROVAL',
  'DRAFT/CANCEL': 'CANCELLED',
  'PENDING_APPROVAL/WITHDRAW': 'DRAFT',
  'PENDING_APPROVAL/CANCEL': 'CANCELLED',
  'PENDING_APPROVAL/REJECT': 'REJECTED',
  'PENDING_APPROVAL/APPROVE_FINAL': 'APPROVED',
  'REJECTED/SUBMIT': 'PENDING_APPROVAL',
  'REJECTED/CANCEL': 'CANCELLED',
  'APPROVED/CANCEL_AFTER_APPROVAL': 'CANCELLED',
};

const anyActor = { isRequester: true, roles: ['FINANCE_MANAGER' as const] };

describe('evaluateRequestTransition: the full state × action table', () => {
  const cases = STATUSES.flatMap((from) => ACTIONS.map((action) => [from, action] as const));
  it.each(cases)('%s --%s-->', (from, action) => {
    const expected = EXPECTED[`${from}/${action}`];
    const result = evaluateRequestTransition({ from, action, actor: anyActor, reason: 'Reason' });
    if (expected === undefined) {
      expect(result).toEqual({
        allowed: false,
        violations: ['INVALID_TRANSITION'],
        to: null,
        cycleEffect: 'NONE',
      });
    } else {
      expect(result).toMatchObject({ allowed: true, violations: [], to: expected });
    }
  });

  it('never leaves CANCELLED (D-07) and never edits APPROVED in place (D-04)', () => {
    for (const action of ACTIONS) {
      expect(
        evaluateRequestTransition({ from: 'CANCELLED', action, actor: anyActor, reason: 'x' })
          .allowed,
      ).toBe(false);
    }
    expect(isRequestEditable('APPROVED')).toBe(false);
  });
});

describe('evaluateRequestTransition: actors, reasons and cycle effects', () => {
  it.each([
    ['DRAFT', 'SUBMIT', 'OPEN_NEW_CYCLE'],
    ['REJECTED', 'SUBMIT', 'OPEN_NEW_CYCLE'],
    ['PENDING_APPROVAL', 'WITHDRAW', 'CLOSE_WITHDRAWN'],
    ['PENDING_APPROVAL', 'CANCEL', 'CLOSE_CANCELLED'],
    ['DRAFT', 'CANCEL', 'NONE'],
    ['REJECTED', 'CANCEL', 'NONE'],
    ['PENDING_APPROVAL', 'REJECT', 'CLOSE_REJECTED'],
    ['PENDING_APPROVAL', 'APPROVE_FINAL', 'CLOSE_APPROVED'],
    ['APPROVED', 'CANCEL_AFTER_APPROVAL', 'NONE'],
  ] as const)('%s --%s--> cycle effect %s', (from, action, effect) => {
    expect(
      evaluateRequestTransition({ from, action, actor: anyActor, reason: 'Reason' }).cycleEffect,
    ).toBe(effect);
  });

  it.each([
    ['DRAFT', 'SUBMIT'],
    ['PENDING_APPROVAL', 'WITHDRAW'],
    ['PENDING_APPROVAL', 'CANCEL'],
  ] as const)('only the requester may %s→%s', (from, action) => {
    const result = evaluateRequestTransition({
      from,
      action,
      actor: { isRequester: false, roles: ['SENIOR_MANAGEMENT'] },
      reason: 'r',
    });
    expect(result.violations).toEqual(['ACTOR_NOT_ALLOWED']);
  });

  it.each([
    [['FINANCE_MANAGER'], true],
    [['SENIOR_MANAGEMENT'], true],
    [['CEO'], false],
    [['ADMIN'], false],
    [[], false],
  ] as const)('post-approval cancel by roles %j → %s (D-10, ND-01)', (roles, allowed) => {
    const result = evaluateRequestTransition({
      from: 'APPROVED',
      action: 'CANCEL_AFTER_APPROVAL',
      actor: { isRequester: true, roles: [...roles] },
      reason: 'r',
    });
    expect(result.allowed).toBe(allowed);
  });

  it('leaves approver authority to evaluateStepDecision', () => {
    expect(
      evaluateRequestTransition({
        from: 'PENDING_APPROVAL',
        action: 'APPROVE_FINAL',
        actor: { isRequester: false, roles: [] },
      }).allowed,
    ).toBe(true);
  });

  it.each([
    ['DRAFT', 'CANCEL'],
    ['PENDING_APPROVAL', 'REJECT'],
    ['APPROVED', 'CANCEL_AFTER_APPROVAL'],
  ] as const)('requires a reason for %s→%s', (from, action) => {
    for (const reason of [undefined, null, '  ']) {
      expect(
        evaluateRequestTransition({ from, action, actor: anyActor, reason }).violations,
      ).toEqual(['REASON_REQUIRED']);
    }
  });

  it('does not require a reason to submit or withdraw', () => {
    expect(
      evaluateRequestTransition({ from: 'DRAFT', action: 'SUBMIT', actor: anyActor }).allowed,
    ).toBe(true);
    expect(
      evaluateRequestTransition({ from: 'PENDING_APPROVAL', action: 'WITHDRAW', actor: anyActor })
        .allowed,
    ).toBe(true);
  });

  it('rejects malformed input', () => {
    expect(() =>
      evaluateRequestTransition({ from: 'COMPLETED', action: 'SUBMIT', actor: anyActor } as never),
    ).toThrow(PolicyInputError);
  });
});

describe('isRequestEditable (§6.2)', () => {
  it.each([
    ['DRAFT', true],
    ['REJECTED', true],
    ['PENDING_APPROVAL', false],
    ['APPROVED', false],
    ['CANCELLED', false],
  ] as const)('%s → %s', (status, editable) => {
    expect(isRequestEditable(status)).toBe(editable);
  });

  it('rejects an unknown status', () => {
    expect(() => isRequestEditable('COMPLETED' as never)).toThrow(PolicyInputError);
  });
});

describe('cycle and delegation state tables', () => {
  it.each([
    [CYCLE_TRANSITIONS, 'ACTIVE', 'APPROVED', true],
    [CYCLE_TRANSITIONS, 'ACTIVE', 'WITHDRAWN', true],
    [CYCLE_TRANSITIONS, 'APPROVED', 'ACTIVE', false],
    [CYCLE_TRANSITIONS, 'REJECTED', 'ACTIVE', false],
    [DELEGATION_TRANSITIONS, 'PENDING', 'APPROVED', true],
    [DELEGATION_TRANSITIONS, 'PENDING', 'ENDED_EARLY', false],
    [DELEGATION_TRANSITIONS, 'APPROVED', 'ENDED_EARLY', true],
    [DELEGATION_TRANSITIONS, 'ENDED_EARLY', 'APPROVED', false],
    [DELEGATION_TRANSITIONS, 'UNKNOWN', 'APPROVED', false],
    // Inherited object keys are not states (no TypeError, no prototype lookup).
    [CYCLE_TRANSITIONS, 'constructor', 'APPROVED', false],
    [CYCLE_TRANSITIONS, '__proto__', 'APPROVED', false],
    [DELEGATION_TRANSITIONS, 'toString', 'APPROVED', false],
  ])('%#: %s → %s = %s', (table, from, to, allowed) => {
    expect(isAllowedTransition(table, from, to)).toBe(allowed);
  });
});

describe('approval cycle progression (§6.1, §7.1)', () => {
  const chain = determineApprovalChain({
    totalAmount: '60000.00',
    budgetExceeded: false,
    policy: FIN_POL_007_V2_0,
  }).steps;
  const initial = buildCycleSteps(chain);
  const statuses = (steps: CycleStep[]) => steps.map((s) => s.status);

  it('starts with the first step PENDING and the rest WAITING', () => {
    expect(initial).toEqual([
      { stepOrder: 1, requiredAuthority: 'PM', status: 'PENDING', stage: 1 },
      { stepOrder: 2, requiredAuthority: 'FINANCE', status: 'WAITING', stage: 2 },
      { stepOrder: 3, requiredAuthority: 'CEO', status: 'WAITING', stage: 3 },
    ]);
  });

  it('moves through every step in order and approves after the last one', () => {
    const one = applyStepDecision({ steps: initial, decision: 'APPROVED' });
    expect(one).toMatchObject({
      cycleStatus: 'ACTIVE',
      requestStatus: 'PENDING_APPROVAL',
      nextStepOrder: 2,
    });
    expect(statuses(one.steps)).toEqual(['APPROVED', 'PENDING', 'WAITING']);
    const two = applyStepDecision({ steps: one.steps, decision: 'APPROVED' });
    expect(statuses(two.steps)).toEqual(['APPROVED', 'APPROVED', 'PENDING']);
    const three = applyStepDecision({ steps: two.steps, decision: 'APPROVED' });
    expect(three).toMatchObject({
      cycleStatus: 'APPROVED',
      requestStatus: 'APPROVED',
      nextStepOrder: null,
    });
    expect(statuses(three.steps)).toEqual(['APPROVED', 'APPROVED', 'APPROVED']);
  });

  it('rejects the request and closes the waiting steps on a rejection', () => {
    const one = applyStepDecision({ steps: initial, decision: 'APPROVED' });
    const rejected = applyStepDecision({ steps: one.steps, decision: 'REJECTED' });
    expect(rejected).toMatchObject({
      cycleStatus: 'REJECTED',
      requestStatus: 'REJECTED',
      nextStepOrder: null,
    });
    expect(statuses(rejected.steps)).toEqual(['APPROVED', 'REJECTED', 'CLOSED']);
  });

  it('works on unsorted input', () => {
    const outcome = applyStepDecision({ steps: [...initial].reverse(), decision: 'APPROVED' });
    expect(outcome.steps.map((s) => s.stepOrder)).toEqual([1, 2, 3]);
  });

  it('refuses a cycle without a pending step', () => {
    const closed = initial.map((s) => ({ ...s, status: 'CLOSED' as const }));
    expect(() => applyStepDecision({ steps: closed, decision: 'APPROVED' })).toThrow(RangeError);
  });

  it.each(['WITHDRAWN', 'CANCELLED'] as const)(
    'closes open steps and keeps decisions when %s',
    (closeAs) => {
      const one = applyStepDecision({ steps: initial, decision: 'APPROVED' });
      const closed = closeActiveCycle({ steps: [...one.steps].reverse(), closeAs });
      expect(closed.cycleStatus).toBe(closeAs);
      expect(statuses(closed.steps)).toEqual(['APPROVED', 'CLOSED', 'CLOSED']);
    },
  );

  it('rejects malformed input', () => {
    expect(() => applyStepDecision({ steps: [], decision: 'APPROVED' })).toThrow(PolicyInputError);
    expect(() => closeActiveCycle({ steps: initial, closeAs: 'APPROVED' } as never)).toThrow(
      PolicyInputError,
    );
  });
});
