// Submission requirements owned by the policy (§5.2, §5.3, §6.3): supplier quotations or a complete
// exception (D-29, ND-06), and the budget-overrun declaration (D-30, ND-07). These are "operational
// rules" (ND-19): the UI labels them so; they are configured, not part of FIN-POL-007.
import {
  AttachmentCategory,
  AttachmentStatus,
  AttachmentValidationStatus,
  QuoteException,
} from '@naqsh/contracts';
import { z } from 'zod';

import { parseInput } from './errors.js';
import { settingsSlice } from './settings.js';
import { isBlank } from './util.js';

const AttachmentFacts = z.strictObject({
  category: AttachmentCategory,
  status: AttachmentStatus,
  validationStatus: AttachmentValidationStatus,
});

/** Only active attachments that passed file validation count (§6.3, §10.1). */
function countUsable(
  attachments: readonly z.infer<typeof AttachmentFacts>[],
  category: string,
): number {
  return attachments.filter(
    (a) => a.category === category && a.status === 'ACTIVE' && a.validationStatus === 'ACCEPTED',
  ).length;
}

// ---------------------------------------------------------------------------------------------
// Quotations (§5.2)

export type QuoteViolation =
  | 'INSUFFICIENT_QUOTATIONS'
  | 'EXCEPTION_JUSTIFICATION_REQUIRED'
  | 'EXCEPTION_SUPPORT_DOCUMENT_REQUIRED';

export interface QuoteEvaluation {
  satisfied: boolean;
  violations: QuoteViolation[];
  requiredQuotations: number;
  usableQuotations: number;
  /** The request shows the quotation-exception badge at every step and in reports (§5.2). */
  exceptionBadge: boolean;
}

const QuoteInput = z.strictObject({
  quoteException: QuoteException,
  quoteExceptionReason: z.string().nullable().optional(),
  attachments: z.array(AttachmentFacts),
  settings: settingsSlice('CFG-02'),
});
export type QuoteInput = z.input<typeof QuoteInput>;

/**
 * Three quotations for every request regardless of value (CFG-02), or an exception (SOLE_SOURCE or
 * QUOTES_UNAVAILABLE) with a written justification and at least one EXCEPTION_SUPPORT document. The
 * exception is reviewed by the normal chain; it adds no approval step (ND-06).
 * Each usable QUOTATION attachment counts as one quotation.
 */
export function evaluateQuoteRequirement(input: QuoteInput): QuoteEvaluation {
  const { quoteException, quoteExceptionReason, attachments, settings } = parseInput(
    'evaluateQuoteRequirement',
    QuoteInput,
    input,
  );
  const requiredQuotations = settings['CFG-02'];
  const usableQuotations = countUsable(attachments, 'QUOTATION');
  const violations: QuoteViolation[] = [];

  if (quoteException === 'NONE') {
    if (usableQuotations < requiredQuotations) violations.push('INSUFFICIENT_QUOTATIONS');
  } else {
    if (isBlank(quoteExceptionReason)) violations.push('EXCEPTION_JUSTIFICATION_REQUIRED');
    if (countUsable(attachments, 'EXCEPTION_SUPPORT') === 0) {
      violations.push('EXCEPTION_SUPPORT_DOCUMENT_REQUIRED');
    }
  }

  return {
    satisfied: violations.length === 0,
    violations,
    requiredQuotations,
    usableQuotations,
    exceptionBadge: quoteException !== 'NONE',
  };
}

// ---------------------------------------------------------------------------------------------
// Budget overrun declaration (§5.3)

export type BudgetViolation = 'BUDGET_ANSWER_REQUIRED' | 'BUDGET_REASON_REQUIRED';

export interface BudgetEvaluation {
  satisfied: boolean;
  violations: BudgetViolation[];
  /** The overrun badge shows on every screen and report (§5.3 item 3). */
  overrunBadge: boolean;
}

const BudgetInput = z.strictObject({
  /** null while the question is unanswered (drafts may leave it open). */
  budgetExceeded: z.boolean().nullable(),
  budgetReason: z.string().nullable().optional(),
});
export type BudgetInput = z.input<typeof BudgetInput>;

/** The question is mandatory before submission, and "yes" requires a reason (§5.3 item 1). */
export function evaluateBudgetDeclaration(input: BudgetInput): BudgetEvaluation {
  const { budgetExceeded, budgetReason } = parseInput(
    'evaluateBudgetDeclaration',
    BudgetInput,
    input,
  );
  const violations: BudgetViolation[] = [];
  if (budgetExceeded === null) violations.push('BUDGET_ANSWER_REQUIRED');
  if (budgetExceeded === true && isBlank(budgetReason)) violations.push('BUDGET_REASON_REQUIRED');
  return { satisfied: violations.length === 0, violations, overrunBadge: budgetExceeded === true };
}
