import { determineApprovalChain } from '../approval-chain.js';
import { PolicyInputError } from '../errors.js';
import { FIN_POL_007_V2_0, type PolicyVersion } from '../policy-version.js';

const policy = FIN_POL_007_V2_0;
const summary = (totalAmount: string, budgetExceeded: boolean, p: PolicyVersion = policy) =>
  determineApprovalChain({ totalAmount, budgetExceeded, policy: p }).steps.map(
    (s) => `${s.requiredAuthority}:${s.inclusion}${s.budgetExceptionAckRequired ? ':ACK' : ''}`,
  );

describe('determineApprovalChain: FIN-POL-007 v2.0 matrix (§5.1, §7.2)', () => {
  // Mandatory boundary values of §5.1 plus the extremes of numeric(14,2).
  it.each([
    ['0.01', ['PM:MATRIX']],
    ['9999.99', ['PM:MATRIX']],
    ['10000.00', ['PM:MATRIX', 'FINANCE:MATRIX']],
    ['10000.01', ['PM:MATRIX', 'FINANCE:MATRIX']],
    ['49999.99', ['PM:MATRIX', 'FINANCE:MATRIX']],
    ['50000.00', ['PM:MATRIX', 'FINANCE:MATRIX', 'CEO:MATRIX']],
    ['999999999999.99', ['PM:MATRIX', 'FINANCE:MATRIX', 'CEO:MATRIX']],
  ])('%s SAR within budget → %j', (amount, expected) => {
    expect(summary(amount, false)).toEqual(expected);
  });

  // Budget overrun adds FINANCE and CEO, never removes or duplicates a step (§5.3, ND-07).
  it.each([
    ['0.01', ['PM:MATRIX', 'FINANCE:BUDGET_OVERRUN', 'CEO:BUDGET_OVERRUN']],
    ['9999.99', ['PM:MATRIX', 'FINANCE:BUDGET_OVERRUN', 'CEO:BUDGET_OVERRUN']],
    ['10000.00', ['PM:MATRIX', 'FINANCE:MATRIX:ACK', 'CEO:BUDGET_OVERRUN']],
    ['49999.99', ['PM:MATRIX', 'FINANCE:MATRIX:ACK', 'CEO:BUDGET_OVERRUN']],
    ['50000.00', ['PM:MATRIX', 'FINANCE:MATRIX:ACK', 'CEO:MATRIX:ACK']],
  ])('%s SAR over budget → %j', (amount, expected) => {
    expect(summary(amount, true)).toEqual(expected);
  });

  it('orders the steps PM → FINANCE → CEO and numbers them from 1', () => {
    const chain = determineApprovalChain({ totalAmount: '75000.00', budgetExceeded: true, policy });
    expect(chain).toEqual({
      policyCode: 'FIN-POL-007',
      policyVersion: '2.0',
      amountBand: 'CEO',
      budgetExceeded: true,
      steps: [
        {
          stepOrder: 1,
          stage: 1,
          requiredAuthority: 'PM',
          inclusion: 'MATRIX',
          budgetExceptionAckRequired: false,
        },
        {
          stepOrder: 2,
          stage: 2,
          requiredAuthority: 'FINANCE',
          inclusion: 'MATRIX',
          budgetExceptionAckRequired: true,
        },
        {
          stepOrder: 3,
          stage: 3,
          requiredAuthority: 'CEO',
          inclusion: 'MATRIX',
          budgetExceptionAckRequired: true,
        },
      ],
    });
  });

  it.each([
    ['9999.99', 'BELOW_FINANCE'],
    ['10000.00', 'FINANCE'],
    ['50000.00', 'CEO'],
  ])('reports the amount band of %s as %s even when the budget adds steps', (amount, band) => {
    expect(
      determineApprovalChain({ totalAmount: amount, budgetExceeded: true, policy }).amountBand,
    ).toBe(band);
  });

  it('takes the thresholds from the policy version passed in, not from constants', () => {
    const other: PolicyVersion = {
      code: 'FIN-POL-007',
      version: '9.9-test',
      effectiveFrom: '2030-01-01',
      thresholds: { financeFrom: '5000.00', ceoFrom: '20000.00' },
    };
    expect(summary('4999.99', false, other)).toEqual(['PM:MATRIX']);
    expect(summary('5000.00', false, other)).toEqual(['PM:MATRIX', 'FINANCE:MATRIX']);
    expect(summary('20000.00', false, other)).toEqual([
      'PM:MATRIX',
      'FINANCE:MATRIX',
      'CEO:MATRIX',
    ]);
    expect(
      determineApprovalChain({ totalAmount: '1.00', budgetExceeded: false, policy: other })
        .policyVersion,
    ).toBe('9.9-test');
  });

  it.each([
    ['zero total (§6.3)', { totalAmount: '0.00', budgetExceeded: false, policy }],
    ['negative', { totalAmount: '-1.00', budgetExceeded: false, policy }],
    ['no decimals', { totalAmount: '10000', budgetExceeded: false, policy }],
    ['a float instead of a decimal string', { totalAmount: 10000, budgetExceeded: false, policy }],
    [
      'too many digits for numeric(14,2)',
      { totalAmount: '1000000000000.00', budgetExceeded: false, policy },
    ],
    ['unanswered budget question', { totalAmount: '10.00', budgetExceeded: null, policy }],
    [
      'inverted thresholds',
      {
        totalAmount: '10.00',
        budgetExceeded: false,
        policy: { ...policy, thresholds: { financeFrom: '50000.00', ceoFrom: '10000.00' } },
      },
    ],
    ['unknown field', { totalAmount: '10.00', budgetExceeded: false, policy, vat: '1.50' }],
  ])('rejects malformed input: %s', (_label, input) => {
    expect(() => determineApprovalChain(input as never)).toThrow(PolicyInputError);
  });
});
