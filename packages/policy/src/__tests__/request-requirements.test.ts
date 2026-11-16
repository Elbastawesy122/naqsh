import { PolicyInputError } from '../errors.js';
import { evaluateBudgetDeclaration, evaluateQuoteRequirement } from '../request-requirements.js';
import { settings } from './fixtures.js';

interface Att {
  category: 'QUOTATION' | 'EXCEPTION_SUPPORT' | 'SUPPORTING';
  status: 'ACTIVE' | 'VOIDED' | 'REPLACED';
  validationStatus: 'PENDING' | 'ACCEPTED' | 'REJECTED';
}
const quote = (n: number, extra: Partial<Att> = {}): Att[] =>
  Array.from({ length: n }, () => ({
    category: 'QUOTATION',
    status: 'ACTIVE',
    validationStatus: 'ACCEPTED',
    ...extra,
  }));
const support: Att = {
  category: 'EXCEPTION_SUPPORT',
  status: 'ACTIVE',
  validationStatus: 'ACCEPTED',
};
const cfg = { 'CFG-02': settings['CFG-02'] };

describe('evaluateQuoteRequirement (§5.2, D-29, ND-06)', () => {
  it.each([
    [0, false],
    [2, false],
    [3, true],
    [4, true],
  ])('without an exception, %i usable quotations → satisfied=%s', (n, ok) => {
    const result = evaluateQuoteRequirement({
      quoteException: 'NONE',
      attachments: quote(n),
      settings: cfg,
    });
    expect(result).toEqual({
      satisfied: ok,
      violations: ok ? [] : ['INSUFFICIENT_QUOTATIONS'],
      requiredQuotations: 3,
      usableQuotations: n,
      exceptionBadge: false,
    });
  });

  it.each([
    ['voided', { status: 'VOIDED' as const }],
    ['replaced', { status: 'REPLACED' as const }],
    ['still validating', { validationStatus: 'PENDING' as const }],
    ['rejected by file validation', { validationStatus: 'REJECTED' as const }],
  ])('does not count %s quotation files', (_label, extra) => {
    const result = evaluateQuoteRequirement({
      quoteException: 'NONE',
      attachments: [...quote(2), ...quote(1, extra)],
      settings: cfg,
    });
    expect(result.usableQuotations).toBe(2);
    expect(result.violations).toEqual(['INSUFFICIENT_QUOTATIONS']);
  });

  it('does not count other categories as quotations', () => {
    const attachments: Att[] = [...quote(2), support, { ...support, category: 'SUPPORTING' }];
    expect(
      evaluateQuoteRequirement({ quoteException: 'NONE', attachments, settings: cfg }).satisfied,
    ).toBe(false);
  });

  it('takes the required count from CFG-02', () => {
    expect(
      evaluateQuoteRequirement({
        quoteException: 'NONE',
        attachments: quote(2),
        settings: { 'CFG-02': 2 },
      }).satisfied,
    ).toBe(true);
    expect(
      evaluateQuoteRequirement({
        quoteException: 'NONE',
        attachments: quote(4),
        settings: { 'CFG-02': 5 },
      }).satisfied,
    ).toBe(false);
  });

  describe.each(['SOLE_SOURCE', 'QUOTES_UNAVAILABLE'] as const)('exception %s', (exception) => {
    it('is complete with a justification and one EXCEPTION_SUPPORT document, whatever the quotations', () => {
      expect(
        evaluateQuoteRequirement({
          quoteException: exception,
          quoteExceptionReason: 'Only authorised distributor',
          attachments: [support],
          settings: cfg,
        }),
      ).toEqual({
        satisfied: true,
        violations: [],
        requiredQuotations: 3,
        usableQuotations: 0,
        exceptionBadge: true,
      });
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['blank', '   '],
    ])('needs a justification (%s)', (_label, reason) => {
      const result = evaluateQuoteRequirement({
        quoteException: exception,
        quoteExceptionReason: reason,
        attachments: [support],
        settings: cfg,
      });
      expect(result.violations).toEqual(['EXCEPTION_JUSTIFICATION_REQUIRED']);
    });

    it('needs a usable EXCEPTION_SUPPORT document', () => {
      const result = evaluateQuoteRequirement({
        quoteException: exception,
        quoteExceptionReason: 'Reason',
        attachments: [...quote(3), { ...support, status: 'VOIDED' }],
        settings: cfg,
      });
      expect(result.violations).toEqual(['EXCEPTION_SUPPORT_DOCUMENT_REQUIRED']);
    });

    it('reports both missing conditions together', () => {
      const result = evaluateQuoteRequirement({
        quoteException: exception,
        attachments: [],
        settings: cfg,
      });
      expect(result.violations).toEqual([
        'EXCEPTION_JUSTIFICATION_REQUIRED',
        'EXCEPTION_SUPPORT_DOCUMENT_REQUIRED',
      ]);
      expect(result.exceptionBadge).toBe(true);
    });
  });

  it('rejects malformed input', () => {
    expect(() =>
      evaluateQuoteRequirement({
        quoteException: 'OTHER',
        attachments: [],
        settings: cfg,
      } as never),
    ).toThrow(PolicyInputError);
    expect(() =>
      evaluateQuoteRequirement({
        quoteException: 'NONE',
        attachments: [],
        settings: { 'CFG-02': 0 },
      }),
    ).toThrow(PolicyInputError);
    expect(() =>
      evaluateQuoteRequirement({ quoteException: 'NONE', attachments: [] } as never),
    ).toThrow(PolicyInputError);
  });
});

describe('evaluateBudgetDeclaration (§5.3, D-30, ND-07)', () => {
  it.each([
    [{ budgetExceeded: null }, ['BUDGET_ANSWER_REQUIRED'], false],
    [{ budgetExceeded: false }, [], false],
    [{ budgetExceeded: false, budgetReason: null }, [], false],
    [{ budgetExceeded: true }, ['BUDGET_REASON_REQUIRED'], true],
    [{ budgetExceeded: true, budgetReason: '  ' }, ['BUDGET_REASON_REQUIRED'], true],
    [{ budgetExceeded: true, budgetReason: 'Scope grew' }, [], true],
  ])('%j → %j (badge %s)', (input, violations, badge) => {
    expect(evaluateBudgetDeclaration(input)).toEqual({
      satisfied: violations.length === 0,
      violations,
      overrunBadge: badge,
    });
  });

  it('rejects malformed input', () => {
    expect(() => evaluateBudgetDeclaration({ budgetExceeded: 'yes' } as never)).toThrow(
      PolicyInputError,
    );
  });
});
