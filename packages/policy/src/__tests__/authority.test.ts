import {
  determineEligibleApprovers,
  evaluateStepDecision,
  findMultiStepApprovers,
  resolveDecisionCapacity,
  type AuthorityContext,
  type StepDecisionInput,
} from '../authority.js';
import { PolicyInputError } from '../errors.js';
import { delegation, id, PROJECT_X, PROJECT_Y, USERS } from './fixtures.js';

const AT = '2026-11-15T07:00:00.000Z';

const pmStep = (overrides: Partial<AuthorityContext> = {}): AuthorityContext => ({
  requesterId: USERS.requester,
  requiredAuthority: 'PM',
  projectId: PROJECT_X,
  totalAmount: '12000.00',
  principalUserIds: [USERS.pm],
  delegations: [],
  at: AT,
  ...overrides,
});

const capacity = (actorId: string, ctx: AuthorityContext = pmStep()) =>
  resolveDecisionCapacity({ ...ctx, actorId });

describe('resolveDecisionCapacity (§7.3, §7.4)', () => {
  it('lets the principal decide as PRINCIPAL', () => {
    expect(capacity(USERS.pm)).toEqual({
      allowed: true,
      capacity: 'PRINCIPAL',
      userId: USERS.pm,
      actingForUserId: null,
      delegationId: null,
    });
  });

  it('denies the requester as principal: no self-approval (§4.4, scenario 4)', () => {
    expect(capacity(USERS.pm, pmStep({ requesterId: USERS.pm }))).toEqual({
      allowed: false,
      denial: 'SELF_APPROVAL',
    });
  });

  it('denies the requester as delegate too (scenario 4)', () => {
    const ctx = pmStep({ delegations: [delegation({ delegateId: USERS.requester })] });
    expect(capacity(USERS.requester, ctx)).toEqual({ allowed: false, denial: 'SELF_APPROVAL' });
  });

  it('denies the backup PM without a delegation (D-18)', () => {
    expect(capacity(USERS.backupPm)).toEqual({ allowed: false, denial: 'NO_AUTHORITY' });
  });

  it('lets the backup PM decide with an effective delegation, acting for the delegator', () => {
    expect(capacity(USERS.backupPm, pmStep({ delegations: [delegation()] }))).toEqual({
      allowed: true,
      capacity: 'DELEGATE',
      userId: USERS.backupPm,
      actingForUserId: USERS.pm,
      delegationId: id(301),
    });
  });

  // Scenario 8: outside the delegation's scope → no authority.
  it.each([
    ['another project', delegation({ projectIds: [PROJECT_Y] })],
    ['a cap below the amount', delegation({ maxAmount: '11999.99' })],
    ['another authority', delegation({ authority: 'FINANCE', projectIds: [] })],
    ['a delegator who is no longer the principal', delegation({ delegatorId: USERS.other })],
    ['a pending delegation', delegation({ status: 'PENDING' })],
    ['a rejected delegation', delegation({ status: 'REJECTED' })],
    ['a delegation ended early (scenario 10)', delegation({ status: 'ENDED_EARLY' })],
    ['a delegation for someone else', delegation({ delegateId: USERS.other })],
  ])('denies a delegate with %s', (_label, d) => {
    expect(capacity(USERS.backupPm, pmStep({ delegations: [d] }))).toEqual({
      allowed: false,
      denial: 'NO_AUTHORITY',
    });
  });

  it('accepts a cap equal to the amount', () => {
    expect(
      capacity(USERS.backupPm, pmStep({ delegations: [delegation({ maxAmount: '12000.00' })] }))
        .allowed,
    ).toBe(true);
  });

  // Scenario 9: validity computed at the decision instant, no scheduled job.
  it.each([
    ['one millisecond before starts_at', '2026-11-09T23:59:59.999Z', false],
    ['exactly at starts_at', '2026-11-10T00:00:00.000Z', true],
    ['one millisecond before ends_at', '2026-12-09T23:59:59.999Z', true],
    ['exactly at ends_at', '2026-12-10T00:00:00.000Z', false],
  ])('a delegation checked %s → allowed=%s', (_label, at, allowed) => {
    expect(capacity(USERS.backupPm, pmStep({ delegations: [delegation()], at })).allowed).toBe(
      allowed,
    );
  });

  it('never makes DEPUTY_CEO a principal: only a CEO delegation counts (D-19)', () => {
    const ceoStep = pmStep({ requiredAuthority: 'CEO', principalUserIds: [USERS.ceo] });
    expect(capacity(USERS.deputyCeo, ceoStep).allowed).toBe(false);
    const d = delegation({
      authority: 'CEO',
      projectIds: [],
      delegatorId: USERS.ceo,
      delegateId: USERS.deputyCeo,
    });
    expect(capacity(USERS.deputyCeo, { ...ceoStep, delegations: [d] })).toMatchObject({
      allowed: true,
      capacity: 'DELEGATE',
      actingForUserId: USERS.ceo,
    });
  });

  it('applies FINANCE delegations to any project', () => {
    const d = delegation({
      authority: 'FINANCE',
      projectIds: [],
      delegatorId: USERS.finance,
      delegateId: USERS.other,
    });
    const ctx = pmStep({
      requiredAuthority: 'FINANCE',
      principalUserIds: [USERS.finance],
      projectId: PROJECT_Y,
      delegations: [d],
    });
    expect(capacity(USERS.other, ctx).allowed).toBe(true);
  });

  it('prefers principal capacity when the actor is also a delegate', () => {
    const d = delegation({ delegateId: USERS.pm, delegatorId: USERS.other });
    expect(
      capacity(USERS.pm, pmStep({ principalUserIds: [USERS.pm, USERS.other], delegations: [d] })),
    ).toMatchObject({
      capacity: 'PRINCIPAL',
    });
  });

  it('picks the matching delegation with the lowest id, whatever the input order', () => {
    const ds = [delegation({ id: id(399) }), delegation({ id: id(350) })];
    expect(capacity(USERS.backupPm, pmStep({ delegations: ds }))).toMatchObject({
      delegationId: id(350),
    });
    expect(capacity(USERS.backupPm, pmStep({ delegations: [...ds].reverse() }))).toMatchObject({
      delegationId: id(350),
    });
  });

  it.each([
    ['a zero amount', { totalAmount: '0.00' }],
    ['a bad instant', { at: '15/11/2026' }],
    ['an unknown authority', { requiredAuthority: 'DEPUTY_CEO' }],
    [
      'a malformed delegation',
      { delegations: [delegation({ endsAt: '2026-11-01T00:00:00.000Z' })] },
    ],
  ])('rejects malformed input: %s', (_label, overrides) => {
    expect(() => capacity(USERS.pm, pmStep(overrides as Partial<AuthorityContext>))).toThrow(
      PolicyInputError,
    );
  });
});

describe('determineEligibleApprovers (M-02, ND-02)', () => {
  it('lists the principals and every valid delegate, sorted by user id', () => {
    const result = determineEligibleApprovers(pmStep({ delegations: [delegation()] }));
    expect(result.eligible.map((e) => [e.userId, e.capacity])).toEqual([
      [USERS.pm, 'PRINCIPAL'],
      [USERS.backupPm, 'DELEGATE'],
    ]);
    expect(result).toMatchObject({ requesterIsPrincipal: false, blockedReason: null });
  });

  it('moves the step to the delegate when the requester is the principal', () => {
    const result = determineEligibleApprovers(
      pmStep({ requesterId: USERS.pm, delegations: [delegation()] }),
    );
    expect(result).toEqual({
      eligible: [
        {
          capacity: 'DELEGATE',
          userId: USERS.backupPm,
          actingForUserId: USERS.pm,
          delegationId: id(301),
        },
      ],
      requesterIsPrincipal: true,
      blockedReason: null,
    });
  });

  it('blocks the step with NO_ELIGIBLE_APPROVER (never skips it) when nobody else may decide', () => {
    expect(determineEligibleApprovers(pmStep({ requesterId: USERS.pm }))).toEqual({
      eligible: [],
      requesterIsPrincipal: true,
      blockedReason: 'NO_ELIGIBLE_APPROVER',
    });
    expect(determineEligibleApprovers(pmStep({ principalUserIds: [] })).blockedReason).toBe(
      'NO_ELIGIBLE_APPROVER',
    );
  });

  it('blocks when the only delegate is the requester', () => {
    const result = determineEligibleApprovers(
      pmStep({
        requesterId: USERS.pm,
        delegations: [delegation({ delegatorId: USERS.pm, delegateId: USERS.pm })],
      }),
    );
    expect(result.blockedReason).toBe('NO_ELIGIBLE_APPROVER');
  });

  it('ignores delegations that are not effective at the given instant', () => {
    const result = determineEligibleApprovers(
      pmStep({
        requesterId: USERS.pm,
        delegations: [delegation()],
        at: '2026-12-10T00:00:00.000Z',
      }),
    );
    expect(result.blockedReason).toBe('NO_ELIGIBLE_APPROVER');
  });

  it('rejects malformed input', () => {
    expect(() => determineEligibleApprovers({ ...pmStep(), principalUserIds: ['pm'] })).toThrow(
      PolicyInputError,
    );
  });
});

describe('evaluateStepDecision (§7.4 flowchart)', () => {
  const base = (overrides: Partial<StepDecisionInput> = {}): StepDecisionInput => ({
    ...pmStep(),
    actorId: USERS.pm,
    stepStatus: 'PENDING',
    budgetExceptionAckRequired: false,
    supplierStatus: 'ACTIVE',
    decision: 'APPROVED',
    ...overrides,
  });

  it('allows a principal approval', () => {
    expect(evaluateStepDecision(base())).toEqual({
      allowed: true,
      violations: [],
      capacity: 'PRINCIPAL',
      userId: USERS.pm,
      actingForUserId: null,
      delegationId: null,
    });
  });

  it('allows a delegated approval with the "acting for" data', () => {
    expect(
      evaluateStepDecision(base({ actorId: USERS.backupPm, delegations: [delegation()] })),
    ).toMatchObject({
      allowed: true,
      capacity: 'DELEGATE',
      actingForUserId: USERS.pm,
    });
  });

  it.each([
    ['WAITING', 'STEP_NOT_PENDING'],
    ['APPROVED', 'STEP_NOT_PENDING'],
    ['CLOSED', 'STEP_NOT_PENDING'],
  ] as const)('refuses a step in status %s', (stepStatus, violation) => {
    expect(evaluateStepDecision(base({ stepStatus }))).toEqual({
      allowed: false,
      violations: [violation],
    });
  });

  it.each(['SUSPENDED', 'PENDING_APPROVAL', 'REJECTED'] as const)(
    'blocks approval while the supplier is %s but still allows rejection (D-23, ND-39)',
    (supplierStatus) => {
      expect(evaluateStepDecision(base({ supplierStatus }))).toEqual({
        allowed: false,
        violations: ['SUPPLIER_NOT_ACTIVE'],
      });
      expect(
        evaluateStepDecision(
          base({ supplierStatus, decision: 'REJECTED', comment: 'Supplier suspended' }),
        ).allowed,
      ).toBe(true);
    },
  );

  it('denies self-approval and missing authority', () => {
    expect(evaluateStepDecision(base({ requesterId: USERS.pm }))).toEqual({
      allowed: false,
      violations: ['SELF_APPROVAL'],
    });
    expect(evaluateStepDecision(base({ actorId: USERS.other }))).toEqual({
      allowed: false,
      violations: ['NO_AUTHORITY'],
    });
  });

  it.each([undefined, null, '', '   '])(
    'requires a rejection reason (D-05): comment %j',
    (comment) => {
      expect(evaluateStepDecision(base({ decision: 'REJECTED', comment }))).toEqual({
        allowed: false,
        violations: ['REJECTION_REASON_REQUIRED'],
      });
    },
  );

  it.each([
    [undefined, false],
    [null, false],
    [false, false],
    [true, true],
  ])(
    'requires the explicit budget acknowledgement on approval: ack %j → allowed=%s',
    (ack, allowed) => {
      const result = evaluateStepDecision(
        base({
          requiredAuthority: 'FINANCE',
          principalUserIds: [USERS.finance],
          actorId: USERS.finance,
          budgetExceptionAckRequired: true,
          budgetExceptionAck: ack,
        }),
      );
      expect(result.allowed).toBe(allowed);
      if (!allowed) expect(result.violations).toEqual(['BUDGET_ACK_REQUIRED']);
    },
  );

  it('does not require the budget acknowledgement to reject', () => {
    expect(
      evaluateStepDecision(
        base({ budgetExceptionAckRequired: true, decision: 'REJECTED', comment: 'No' }),
      ).allowed,
    ).toBe(true);
  });

  it('accepts a priority decision only in the PM step (ND-03)', () => {
    expect(evaluateStepDecision(base({ priorityDecision: 'URGENT' })).allowed).toBe(true);
    expect(evaluateStepDecision(base({ priorityDecision: null })).allowed).toBe(true);
    expect(
      evaluateStepDecision(
        base({
          requiredAuthority: 'CEO',
          principalUserIds: [USERS.ceo],
          actorId: USERS.ceo,
          priorityDecision: 'LOW',
        }),
      ),
    ).toEqual({ allowed: false, violations: ['PRIORITY_DECISION_ONLY_IN_PM_STEP'] });
  });

  it('reports every violation in flowchart order', () => {
    const result = evaluateStepDecision(
      base({
        requiredAuthority: 'FINANCE',
        stepStatus: 'WAITING',
        supplierStatus: 'SUSPENDED',
        requesterId: USERS.pm,
        budgetExceptionAckRequired: true,
        priorityDecision: 'URGENT',
      }),
    );
    expect(result).toEqual({
      allowed: false,
      violations: [
        'STEP_NOT_PENDING',
        'SUPPLIER_NOT_ACTIVE',
        'SELF_APPROVAL',
        'BUDGET_ACK_REQUIRED',
        'PRIORITY_DECISION_ONLY_IN_PM_STEP',
      ],
    });
  });

  // D-21 / scenario 7: the same person may decide several steps with the authority of each.
  it('lets one person decide FINANCE and CEO steps when they hold both authorities', () => {
    const both = [USERS.finance];
    for (const requiredAuthority of ['FINANCE', 'CEO'] as const) {
      expect(
        evaluateStepDecision(
          base({ requiredAuthority, principalUserIds: both, actorId: USERS.finance }),
        ).allowed,
      ).toBe(true);
    }
  });

  it('refuses the second step when the same person lacks its authority (scenario 7)', () => {
    expect(
      evaluateStepDecision(
        base({
          requiredAuthority: 'FINANCE',
          principalUserIds: [USERS.finance],
          actorId: USERS.finance,
        }),
      ).allowed,
    ).toBe(true);
    expect(
      evaluateStepDecision(
        base({ requiredAuthority: 'CEO', principalUserIds: [USERS.ceo], actorId: USERS.finance }),
      ),
    ).toEqual({
      allowed: false,
      violations: ['NO_AUTHORITY'],
    });
  });

  it('rejects malformed input', () => {
    expect(() => evaluateStepDecision({ ...base(), decision: 'MAYBE' } as never)).toThrow(
      PolicyInputError,
    );
  });
});

describe('findMultiStepApprovers (ND-38)', () => {
  it('reports users who approved two or more steps of one cycle', () => {
    expect(
      findMultiStepApprovers([
        { stepOrder: 3, decision: 'APPROVED', decidedBy: USERS.finance },
        { stepOrder: 1, decision: 'APPROVED', decidedBy: USERS.pm },
        { stepOrder: 2, decision: 'APPROVED', decidedBy: USERS.finance },
      ]),
    ).toEqual([{ userId: USERS.finance, stepOrders: [2, 3] }]);
  });

  it('ignores rejections and undecided steps', () => {
    expect(
      findMultiStepApprovers([
        { stepOrder: 1, decision: 'APPROVED', decidedBy: USERS.pm },
        { stepOrder: 2, decision: 'REJECTED', decidedBy: USERS.pm },
        { stepOrder: 3, decision: null, decidedBy: null },
        { stepOrder: 4, decision: 'APPROVED', decidedBy: null },
      ]),
    ).toEqual([]);
  });

  it('sorts several users by id', () => {
    const result = findMultiStepApprovers([
      { stepOrder: 1, decision: 'APPROVED', decidedBy: USERS.finance },
      { stepOrder: 2, decision: 'APPROVED', decidedBy: USERS.finance },
      { stepOrder: 3, decision: 'APPROVED', decidedBy: USERS.pm },
      { stepOrder: 4, decision: 'APPROVED', decidedBy: USERS.pm },
    ]);
    expect(result.map((r) => r.userId)).toEqual([USERS.pm, USERS.finance]);
  });

  it('rejects malformed input', () => {
    expect(() =>
      findMultiStepApprovers([{ stepOrder: 0, decision: null, decidedBy: null }]),
    ).toThrow(PolicyInputError);
  });
});
