import {
  evaluateDelegationApproval,
  evaluateEndDelegationEarly,
  isDelegationEffective,
  validateDelegation,
  type DelegationProposalInput,
} from '../delegation.js';
import { PolicyInputError } from '../errors.js';
import { DAY, delegation, id, plus, PROJECT_X, PROJECT_Y, settings, USERS } from './fixtures.js';

const START = '2026-12-01T00:00:00.000Z';
const cfg = { 'CFG-07.max_duration_days': settings['CFG-07.max_duration_days'] };

type Proposal = DelegationProposalInput['delegation'];
const proposal = (overrides: Partial<Proposal> = {}): Proposal => ({
  id: null,
  delegatorId: USERS.finance,
  delegateId: USERS.other,
  authority: 'FINANCE',
  projectIds: [],
  maxAmount: null,
  startsAt: START,
  endsAt: plus(START, 30 * DAY),
  hasSignedDocument: true,
  ...overrides,
});
const validate = (p: Proposal, existing: DelegationProposalInput['existing'] = [], s = cfg) =>
  validateDelegation({ delegation: p, existing, settings: s });

describe('isDelegationEffective (§7.5: starts_at ≤ now < ends_at, approved, not ended)', () => {
  it.each([
    ['APPROVED', '2026-11-10T00:00:00.000Z', true],
    ['APPROVED', '2026-11-09T23:59:59.999Z', false],
    ['APPROVED', '2026-12-09T23:59:59.999Z', true],
    ['APPROVED', '2026-12-10T00:00:00.000Z', false],
    ['PENDING', '2026-11-20T00:00:00.000Z', false],
    ['REJECTED', '2026-11-20T00:00:00.000Z', false],
    ['ENDED_EARLY', '2026-11-20T00:00:00.000Z', false],
  ] as const)('%s at %s → %s', (status, at, expected) => {
    expect(isDelegationEffective({ delegation: delegation({ status }), at })).toBe(expected);
  });

  it('rejects a delegation whose end is not after its start, and a missing instant', () => {
    expect(() =>
      isDelegationEffective({
        delegation: delegation({ endsAt: '2026-11-10T00:00:00.000Z' }),
        at: START,
      }),
    ).toThrow(PolicyInputError);
    expect(() => isDelegationEffective({ delegation: delegation() } as never)).toThrow(
      PolicyInputError,
    );
  });
});

describe('validateDelegation (D-17, D-19, ND-08)', () => {
  it('accepts a complete, time-boxed delegation', () => {
    expect(validate(proposal())).toEqual({
      valid: true,
      violations: [],
      overlappingDelegationIds: [],
    });
  });

  it.each([
    [90 * DAY, true],
    [90 * DAY + 1, false],
  ])('applies the CFG-07 maximum duration inclusively (%i ms)', (duration, valid) => {
    const result = validate(proposal({ endsAt: plus(START, duration) }));
    expect(result.violations).toEqual(valid ? [] : ['DURATION_EXCEEDS_MAXIMUM']);
  });

  it('reads the maximum from settings', () => {
    expect(
      validate(proposal({ endsAt: plus(START, 31 * DAY) }), [], { 'CFG-07.max_duration_days': 30 })
        .violations,
    ).toEqual(['DURATION_EXCEEDS_MAXIMUM']);
  });

  it.each([
    ['equal to', START],
    ['before', plus(START, -1)],
  ])('rejects an end %s the start (no permanent or empty delegation)', (_label, endsAt) => {
    expect(validate(proposal({ endsAt })).violations).toEqual(['END_NOT_AFTER_START']);
  });

  it.each<[string, Partial<Proposal>, string]>([
    ['delegating to oneself', { delegateId: USERS.finance }, 'SELF_DELEGATION'],
    ['no signed document', { hasSignedDocument: false }, 'SIGNED_DOCUMENT_REQUIRED'],
    [
      'a PM delegation without projects',
      { authority: 'PM', delegatorId: USERS.pm },
      'PM_DELEGATION_REQUIRES_PROJECTS',
    ],
    [
      'projects on a CEO delegation',
      { authority: 'CEO', projectIds: [PROJECT_X] },
      'PROJECTS_ONLY_FOR_PM_DELEGATION',
    ],
  ])('rejects %s', (_label, overrides, violation) => {
    expect(validate(proposal(overrides)).violations).toEqual([violation]);
  });

  describe('no overlapping approved delegations for the same authority and project', () => {
    const existingFinance = delegation({
      id: id(310),
      authority: 'FINANCE',
      projectIds: [],
      delegatorId: USERS.finance,
      startsAt: plus(START, 10 * DAY),
      endsAt: plus(START, 40 * DAY),
    });

    it('reports an overlap with its id', () => {
      expect(validate(proposal(), [existingFinance])).toEqual({
        valid: false,
        violations: ['OVERLAPS_APPROVED_DELEGATION'],
        overlappingDelegationIds: [id(310)],
      });
    });

    it('treats intervals as half-open: back-to-back delegations do not overlap', () => {
      const before = { ...existingFinance, startsAt: plus(START, -10 * DAY), endsAt: START };
      const after = {
        ...existingFinance,
        id: id(311),
        startsAt: plus(START, 30 * DAY),
        endsAt: plus(START, 60 * DAY),
      };
      expect(validate(proposal(), [before, after]).valid).toBe(true);
    });

    it.each(['PENDING', 'REJECTED', 'ENDED_EARLY'] as const)('ignores %s delegations', (status) => {
      expect(validate(proposal(), [{ ...existingFinance, status }]).valid).toBe(true);
    });

    it('ignores other authorities and the row being approved itself', () => {
      expect(validate(proposal(), [{ ...existingFinance, authority: 'CEO' }]).valid).toBe(true);
      expect(validate(proposal({ id: id(310) }), [existingFinance]).valid).toBe(true);
    });

    it('compares PM delegations per project', () => {
      const pm = proposal({ authority: 'PM', delegatorId: USERS.pm, projectIds: [PROJECT_X] });
      const other = delegation({
        id: id(320),
        projectIds: [PROJECT_Y],
        startsAt: START,
        endsAt: plus(START, 10 * DAY),
      });
      expect(validate(pm, [other]).valid).toBe(true);
      expect(
        validate(pm, [{ ...other, projectIds: [PROJECT_Y, PROJECT_X] }]).overlappingDelegationIds,
      ).toEqual([id(320)]);
    });

    it('sorts several overlapping ids', () => {
      const a = { ...existingFinance, id: id(390) };
      const b = { ...existingFinance, id: id(380) };
      expect(validate(proposal(), [a, b]).overlappingDelegationIds).toEqual([id(380), id(390)]);
    });
  });

  it('reports several violations together', () => {
    expect(
      validate(proposal({ delegateId: USERS.finance, hasSignedDocument: false, endsAt: START }))
        .violations,
    ).toEqual(['SELF_DELEGATION', 'END_NOT_AFTER_START', 'SIGNED_DOCUMENT_REQUIRED']);
  });

  it('rejects malformed input', () => {
    expect(() => validate(proposal({ maxAmount: '10' }))).toThrow(PolicyInputError);
    expect(() => validate(proposal(), [], { 'CFG-07.max_duration_days': 0 })).toThrow(
      PolicyInputError,
    );
  });
});

describe('evaluateDelegationApproval (D-15)', () => {
  const pending = delegation({ status: 'PENDING' });
  const senior = { userId: USERS.senior, roles: ['SENIOR_MANAGEMENT' as const] };

  it('lets Senior Management approve, or reject with a reason', () => {
    expect(
      evaluateDelegationApproval({ actor: senior, delegation: pending, decision: 'APPROVE' }),
    ).toEqual({ allowed: true, violations: [] });
    expect(
      evaluateDelegationApproval({
        actor: senior,
        delegation: pending,
        decision: 'REJECT',
        reason: 'Missing scope',
      }).allowed,
    ).toBe(true);
  });

  it('does not exclude the delegator: §7.5 only excludes the delegate', () => {
    const ceoAsSenior = { userId: USERS.pm, roles: ['SENIOR_MANAGEMENT' as const] };
    expect(
      evaluateDelegationApproval({ actor: ceoAsSenior, delegation: pending, decision: 'APPROVE' })
        .allowed,
    ).toBe(true);
  });

  it.each([
    [
      'a non Senior Management user',
      { actor: { userId: USERS.senior, roles: ['ADMIN' as const] } },
      ['NOT_SENIOR_MANAGEMENT'],
    ],
    [
      'the delegate',
      { actor: { userId: USERS.backupPm, roles: ['SENIOR_MANAGEMENT' as const] } },
      ['APPROVER_IS_DELEGATE'],
    ],
    ['an already approved delegation', { delegation: delegation() }, ['INVALID_STATUS']],
    [
      'a rejection without reason',
      { decision: 'REJECT' as const, reason: ' ' },
      ['REASON_REQUIRED'],
    ],
  ])('refuses %s', (_label, overrides, violations) => {
    expect(
      evaluateDelegationApproval({
        actor: senior,
        delegation: pending,
        decision: 'APPROVE',
        ...overrides,
      }),
    ).toEqual({
      allowed: false,
      violations,
    });
  });
});

describe('evaluateEndDelegationEarly (D-20)', () => {
  const at = '2026-11-20T00:00:00.000Z';
  const input = {
    actor: { userId: USERS.pm, roles: [] },
    delegation: delegation(),
    reason: 'Returned early',
    at,
  };

  it('lets the delegator or Senior Management end an approved delegation with a reason', () => {
    expect(evaluateEndDelegationEarly(input)).toEqual({ allowed: true, violations: [] });
    expect(
      evaluateEndDelegationEarly({
        ...input,
        actor: { userId: USERS.senior, roles: ['SENIOR_MANAGEMENT'] },
      }).allowed,
    ).toBe(true);
  });

  it('applies to an approved delegation that has not started yet', () => {
    expect(evaluateEndDelegationEarly({ ...input, at: '2026-11-01T00:00:00.000Z' }).allowed).toBe(
      true,
    );
  });

  it.each([
    [
      'anyone else',
      { actor: { userId: USERS.backupPm, roles: ['ADMIN' as const] } },
      ['NOT_DELEGATOR_OR_SENIOR_MANAGEMENT'],
    ],
    ['a pending delegation', { delegation: delegation({ status: 'PENDING' }) }, ['INVALID_STATUS']],
    [
      'an ended delegation',
      { delegation: delegation({ status: 'ENDED_EARLY' }) },
      ['INVALID_STATUS'],
    ],
    ['a delegation at its end', { at: '2026-12-10T00:00:00.000Z' }, ['ALREADY_EXPIRED']],
    ['no reason', { reason: null }, ['REASON_REQUIRED']],
  ])('refuses %s', (_label, overrides, violations) => {
    expect(evaluateEndDelegationEarly({ ...input, ...overrides })).toEqual({
      allowed: false,
      violations,
    });
  });
});
