// Approval chain (§5.1, §5.3, §7.2; D-28, D-30, ND-07).
//
// | Amount (VAT-inclusive)    | Budget exceeded | Chain                                         |
// | < 10,000                  | no              | PM                                            |
// | < 10,000                  | yes             | PM → FINANCE → CEO                            |
// | 10,000 to < 50,000        | no              | PM → FINANCE                                  |
// | 10,000 to < 50,000        | yes             | PM → FINANCE → CEO                            |
// | ≥ 50,000                  | no or yes       | PM → FINANCE → CEO (ack of the overrun if yes) |
//
// A budget overrun never removes or skips a step (§5.3 item 5) and never duplicates one: FINANCE and
// CEO are added when the amount alone does not require them; when the amount already requires them
// they are asked for an explicit acknowledgement of the overrun within their decision (§5.3 item 4).
import type { Authority } from '@naqsh/contracts';
import { z } from 'zod';

import { parseInput } from './errors.js';
import { PositiveMoney, toHalalas } from './money.js';
import { PolicyVersionSchema } from './policy-version.js';

/** Why a step is in the chain. */
export type StepInclusion = 'MATRIX' | 'BUDGET_OVERRUN';

export interface ChainStep {
  stepOrder: number;
  requiredAuthority: Authority;
  inclusion: StepInclusion;
  /** True when the step must explicitly acknowledge the budget overrun in its decision. */
  budgetExceptionAckRequired: boolean;
}

export interface ApprovalChain {
  policyCode: string;
  policyVersion: string;
  /** The matrix band of the amount alone, before any budget-overrun addition. */
  amountBand: 'BELOW_FINANCE' | 'FINANCE' | 'CEO';
  budgetExceeded: boolean;
  steps: ChainStep[];
}

const ChainInput = z.strictObject({
  /** purchase_requests.total_amount: VAT-inclusive, computed by the server (D-28). */
  totalAmount: PositiveMoney,
  /** The answer to "does it exceed the approved budget?", required before submission (§5.3). */
  budgetExceeded: z.boolean(),
  policy: PolicyVersionSchema,
});
export type ChainInput = z.input<typeof ChainInput>;

const ORDER: readonly Authority[] = ['PM', 'FINANCE', 'CEO'];

export function determineApprovalChain(input: ChainInput): ApprovalChain {
  const { totalAmount, budgetExceeded, policy } = parseInput(
    'determineApprovalChain',
    ChainInput,
    input,
  );
  const amount = toHalalas(totalAmount);

  const amountBand: ApprovalChain['amountBand'] =
    amount >= toHalalas(policy.thresholds.ceoFrom)
      ? 'CEO'
      : amount >= toHalalas(policy.thresholds.financeFrom)
        ? 'FINANCE'
        : 'BELOW_FINANCE';

  const byMatrix = new Set<Authority>(['PM']);
  if (amountBand !== 'BELOW_FINANCE') byMatrix.add('FINANCE');
  if (amountBand === 'CEO') byMatrix.add('CEO');

  const steps: ChainStep[] = [];
  for (const authority of ORDER) {
    const inMatrix = byMatrix.has(authority);
    // A budget overrun requires the financial and executive approvals (§5.3 item 4).
    if (!inMatrix && !budgetExceeded) continue;
    steps.push({
      stepOrder: steps.length + 1,
      requiredAuthority: authority,
      inclusion: inMatrix ? 'MATRIX' : 'BUDGET_OVERRUN',
      budgetExceptionAckRequired: budgetExceeded && inMatrix && authority !== 'PM',
    });
  }

  return {
    policyCode: policy.code,
    policyVersion: policy.version,
    amountBand,
    budgetExceeded,
    steps,
  };
}
