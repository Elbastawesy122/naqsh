// Approval chain (§5.1, §5.3, §7.2; D-28, D-30, ND-07).
//
// Thresholds come from the policy version (v2.1: Finance 7,500, CEO 50,000, joint 300,000 SAR):
//
// | Amount (VAT-inclusive)    | Budget exceeded | Chain                                                   |
// | < Finance                 | no              | PM                                                      |
// | < Finance                 | yes             | PM → FINANCE → CEO                                      |
// | Finance to < CEO          | no              | PM → FINANCE                                            |
// | Finance to < CEO          | yes             | PM → FINANCE → CEO                                      |
// | CEO to < joint            | no or yes       | PM → FINANCE → CEO (ack of the overrun if yes)          |
// | ≥ joint (v2.1: 300,000)   | no or yes       | PM → FINANCE → {CEO + DEPUTY_CEO} (one stage, both required) |
//
// Steps run stage by stage. The joint stage holds two steps that are both PENDING at once: either
// may decide first, the stage completes only when both approved, and the same person can't decide
// both (enforced at decision time by the caller, including through a delegation). A budget overrun
// adds FINANCE and CEO only; DEPUTY_CEO is required by the amount alone.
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
  /** Steps with the same stage run in parallel; a stage starts when the previous one completed. */
  stage: number;
  requiredAuthority: Authority;
  inclusion: StepInclusion;
  /** True when the step must explicitly acknowledge the budget overrun in its decision. */
  budgetExceptionAckRequired: boolean;
}

export interface ApprovalChain {
  policyCode: string;
  policyVersion: string;
  /** The matrix band of the amount alone, before any budget-overrun addition. */
  amountBand: 'BELOW_FINANCE' | 'FINANCE' | 'CEO' | 'JOINT_EXECUTIVE';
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

const ORDER: readonly Authority[] = ['PM', 'FINANCE', 'CEO', 'DEPUTY_CEO'];
/** CEO and DEPUTY_CEO share the executive stage. */
const STAGE: Readonly<Record<Authority, number>> = { PM: 1, FINANCE: 2, CEO: 3, DEPUTY_CEO: 3 };

export function determineApprovalChain(input: ChainInput): ApprovalChain {
  const { totalAmount, budgetExceeded, policy } = parseInput(
    'determineApprovalChain',
    ChainInput,
    input,
  );
  const amount = toHalalas(totalAmount);

  const joint = policy.thresholds.jointExecutiveFrom;
  const amountBand: ApprovalChain['amountBand'] =
    joint !== undefined && amount >= toHalalas(joint)
      ? 'JOINT_EXECUTIVE'
      : amount >= toHalalas(policy.thresholds.ceoFrom)
        ? 'CEO'
        : amount >= toHalalas(policy.thresholds.financeFrom)
          ? 'FINANCE'
          : 'BELOW_FINANCE';

  const byMatrix = new Set<Authority>(['PM']);
  if (amountBand !== 'BELOW_FINANCE') byMatrix.add('FINANCE');
  if (amountBand === 'CEO' || amountBand === 'JOINT_EXECUTIVE') byMatrix.add('CEO');
  if (amountBand === 'JOINT_EXECUTIVE') byMatrix.add('DEPUTY_CEO');

  const steps: ChainStep[] = [];
  for (const authority of ORDER) {
    const inMatrix = byMatrix.has(authority);
    // A budget overrun requires the financial and executive approvals (§5.3 item 4).
    if (!inMatrix && !budgetExceeded) continue;
    // An overrun adds Finance and CEO only (§5.3 item 4); the Deputy CEO step comes from the amount.
    if (!inMatrix && authority === 'DEPUTY_CEO') continue;
    steps.push({
      stepOrder: steps.length + 1,
      stage: STAGE[authority],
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
