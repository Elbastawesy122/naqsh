// FIN-POL-007 v2.1 (owner-approved change, 2026-11-19): Finance threshold 7,500 SAR (was 10,000),
// CEO 50,000 unchanged, and from 300,000 SAR the CEO AND the Deputy CEO must both approve, as two
// parallel steps of one stage. v2.0 stays unchanged for cycles that started under it (§7.1).
import { determineApprovalChain } from '../approval-chain.js';
import {
  ACTIVE_POLICY_VERSION,
  FIN_POL_007_V2_0,
  FIN_POL_007_V2_1,
  findPolicyVersion,
} from '../policy-version.js';
import { applyStepDecision, buildCycleSteps } from '../transitions.js';

const chainOf = (totalAmount: string, budgetExceeded = false, policy = FIN_POL_007_V2_1) =>
  determineApprovalChain({ totalAmount, budgetExceeded, policy }).steps.map(
    (s) => `${s.requiredAuthority}@${String(s.stage)}${s.budgetExceptionAckRequired ? ':ACK' : ''}`,
  );

describe('v2.1 is the active version; v2.0 is kept for its cycles', () => {
  it('has thresholds 7,500 / 50,000 / 300,000', () => {
    expect(ACTIVE_POLICY_VERSION).toBe(FIN_POL_007_V2_1);
    expect(FIN_POL_007_V2_1.thresholds).toEqual({
      financeFrom: '7500.00',
      ceoFrom: '50000.00',
      jointExecutiveFrom: '300000.00',
    });
    expect(findPolicyVersion({ code: 'FIN-POL-007', version: '2.0' })).toBe(FIN_POL_007_V2_0);
    expect(findPolicyVersion({ code: 'FIN-POL-007', version: '2.1' })).toBe(FIN_POL_007_V2_1);
  });

  it('leaves v2.0 behaviour unchanged (9,999.99 is still PM only; no Deputy CEO step)', () => {
    expect(chainOf('9999.99', false, FIN_POL_007_V2_0)).toEqual(['PM@1']);
    expect(chainOf('400000.00', false, FIN_POL_007_V2_0)).toEqual(['PM@1', 'FINANCE@2', 'CEO@3']);
  });
});

describe('Finance threshold 7,500', () => {
  it.each([
    ['7499.99', ['PM@1']],
    ['7500.00', ['PM@1', 'FINANCE@2']],
    ['7500.01', ['PM@1', 'FINANCE@2']],
    ['9999.99', ['PM@1', 'FINANCE@2']], // was PM only under v2.0
    ['49999.99', ['PM@1', 'FINANCE@2']],
    ['50000.00', ['PM@1', 'FINANCE@2', 'CEO@3']],
  ])('%s -> %j', (amount, chain) => {
    expect(chainOf(amount)).toEqual(chain);
  });

  it('a budget overrun below 7,500 still adds Finance and CEO, never the Deputy CEO', () => {
    expect(chainOf('7499.99', true)).toEqual(['PM@1', 'FINANCE@2', 'CEO@3']);
  });
});

describe('joint executive tier 300,000 (CEO + Deputy CEO, one parallel stage)', () => {
  it.each([
    ['299999.99', ['PM@1', 'FINANCE@2', 'CEO@3']],
    ['300000.00', ['PM@1', 'FINANCE@2', 'CEO@3', 'DEPUTY_CEO@3']],
    ['300000.01', ['PM@1', 'FINANCE@2', 'CEO@3', 'DEPUTY_CEO@3']],
  ])('%s -> %j', (amount, chain) => {
    expect(chainOf(amount)).toEqual(chain);
  });

  it('with an overrun, Finance, CEO and Deputy CEO acknowledge it (all three are in the matrix)', () => {
    expect(chainOf('300000.00', true)).toEqual([
      'PM@1',
      'FINANCE@2:ACK',
      'CEO@3:ACK',
      'DEPUTY_CEO@3:ACK',
    ]);
  });

  const joint = () =>
    buildCycleSteps(
      determineApprovalChain({
        totalAmount: '300000.00',
        budgetExceeded: false,
        policy: FIN_POL_007_V2_1,
      }).steps,
    );
  const approve = (
    steps: ReturnType<typeof buildCycleSteps>,
    stepOrder: number,
    decision: 'APPROVED' | 'REJECTED' = 'APPROVED',
  ) => applyStepDecision({ steps, decision, stepOrder });

  it('opens both executive steps together after Finance', () => {
    let steps = joint();
    expect(steps.map((s) => s.status)).toEqual(['PENDING', 'WAITING', 'WAITING', 'WAITING']);
    steps = approve(steps, 1).steps;
    const afterFinance = approve(steps, 2);
    expect(afterFinance.nextStepOrders).toEqual([3, 4]);
    expect(afterFinance.steps.map((s) => s.status)).toEqual([
      'APPROVED',
      'APPROVED',
      'PENDING',
      'PENDING',
    ]);
  });

  it.each([
    ['CEO first', 3, 4],
    ['Deputy CEO first', 4, 3],
  ])('%s: one approval alone keeps the request pending; the second completes it', (_l, a, b) => {
    let steps = approve(approve(joint(), 1).steps, 2).steps;
    const one = approve(steps, a);
    expect(one).toMatchObject({ cycleStatus: 'ACTIVE', requestStatus: 'PENDING_APPROVAL' });
    expect(one.nextStepOrders).toEqual([]);
    steps = one.steps;
    expect(approve(steps, b)).toMatchObject({ cycleStatus: 'APPROVED', requestStatus: 'APPROVED' });
  });

  it('a rejection by either executive rejects the request and closes the other step', () => {
    const steps = approve(approve(joint(), 1).steps, 2).steps;
    const rejected = approve(steps, 4, 'REJECTED');
    expect(rejected).toMatchObject({ cycleStatus: 'REJECTED', requestStatus: 'REJECTED' });
    expect(rejected.steps.map((s) => s.status)).toEqual([
      'APPROVED',
      'APPROVED',
      'CLOSED',
      'REJECTED',
    ]);
  });

  it('steps without a stage (the pre-v2.1 shape) still run one at a time', () => {
    const steps = buildCycleSteps([
      { stepOrder: 1, requiredAuthority: 'PM' },
      { stepOrder: 2, requiredAuthority: 'FINANCE' },
    ]);
    expect(steps).toEqual([
      { stepOrder: 1, requiredAuthority: 'PM', status: 'PENDING' },
      { stepOrder: 2, requiredAuthority: 'FINANCE', status: 'WAITING' },
    ]);
    const first = applyStepDecision({ steps, decision: 'APPROVED' });
    expect(first.nextStepOrders).toEqual([2]);
    expect(applyStepDecision({ steps: first.steps, decision: 'APPROVED' }).cycleStatus).toBe(
      'APPROVED',
    );
  });

  it('refuses to decide a step that is not pending (no skipping)', () => {
    expect(() => approve(joint(), 3)).toThrow(RangeError);
  });
});
