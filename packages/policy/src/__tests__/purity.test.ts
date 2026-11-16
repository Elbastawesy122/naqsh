// Acceptance criteria of F5 (§23.5): pure, deterministic rules with no database, network, file or
// clock dependency; settings and policy version are explicit inputs.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as policy from '../index.js';
import { delegation, PROJECT_X, settings, SUN_10, SUPPLIER_S, USERS, id } from './fixtures.js';

const SRC = join(process.cwd(), 'src');
const sources = readdirSync(SRC)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => ({ file: f, text: readFileSync(join(SRC, f), 'utf8') }));

describe('policy sources stay pure', () => {
  it('has source files to check', () => {
    expect(sources.length).toBeGreaterThan(5);
  });

  it.each([
    ['the system clock (Date.now)', /Date\.now\s*\(/],
    ['the system clock (new Date())', /new Date\(\s*\)/],
    ['performance timers', /performance\.now/],
    ['randomness', /Math\.random|crypto\./],
    ['environment variables', /process\.env/],
    ['timers', /setTimeout|setInterval/],
  ])('never uses %s', (_label, pattern) => {
    expect(sources.filter((s) => pattern.test(s.text)).map((s) => s.file)).toEqual([]);
  });

  it('imports only zod, @naqsh/contracts and its own modules', () => {
    const imports = sources.flatMap((s) =>
      [...s.text.matchAll(/from '([^']+)'/g)].map((m) => [s.file, m[1]]),
    );
    const foreign = imports.filter(
      ([, spec]) => !(spec === 'zod' || spec === '@naqsh/contracts' || spec?.startsWith('./')),
    );
    expect(foreign).toEqual([]);
  });
});

/** One representative call per public rule, with fixed inputs. */
function runEveryRule(): unknown[] {
  const ctx = {
    requesterId: USERS.requester,
    requiredAuthority: 'PM' as const,
    projectId: PROJECT_X,
    totalAmount: '12000.00',
    principalUserIds: [USERS.pm],
    delegations: [delegation()],
    at: SUN_10,
  };
  return [
    policy.determineApprovalChain({
      totalAmount: '12000.00',
      budgetExceeded: true,
      policy: policy.ACTIVE_POLICY_VERSION,
    }),
    policy.evaluateQuoteRequirement({
      quoteException: 'NONE',
      attachments: [],
      settings: { 'CFG-02': settings['CFG-02'] },
    }),
    policy.evaluateBudgetDeclaration({ budgetExceeded: true, budgetReason: 'r' }),
    policy.resolveDecisionCapacity({ ...ctx, actorId: USERS.backupPm }),
    policy.determineEligibleApprovers(ctx),
    policy.evaluateStepDecision({
      ...ctx,
      actorId: USERS.pm,
      stepStatus: 'PENDING',
      budgetExceptionAckRequired: false,
      supplierStatus: 'ACTIVE',
      decision: 'APPROVED',
    }),
    policy.isDelegationEffective({ delegation: delegation(), at: SUN_10 }),
    policy.evaluateStepFollowUp({
      stepStatus: 'PENDING',
      assignedAt: SUN_10,
      remindersSent: 0,
      escalated: false,
      now: '2026-11-18T00:00:00.000Z',
      settings: {
        'CFG-04.overdue_business_days': 2,
        'CFG-04.work_days': settings['CFG-04.work_days'],
        'CFG-04.holidays': [],
        'CFG-05.reminder_interval_business_days': 1,
        'CFG-05.reminders_before_escalation': 2,
        'CFG-06': 'SENIOR_MANAGEMENT',
      },
    }),
    policy.evaluateDelegationExpiry({
      delegation: delegation(),
      warningSent: false,
      expiredNoticeSent: false,
      now: SUN_10,
      settings: { 'CFG-07.expiry_warning_hours': 48 },
    }),
    policy.detectReviewFindings({
      request: {
        id: id(900),
        projectId: PROJECT_X,
        supplierId: SUPPLIER_S,
        totalAmount: '6000.00',
        referenceAt: SUN_10,
      },
      others: [
        {
          id: id(901),
          projectId: PROJECT_X,
          supplierId: SUPPLIER_S,
          totalAmount: '5990.00',
          referenceAt: SUN_10,
          descriptionSimilarity: 0.7,
        },
      ],
      policy: policy.ACTIVE_POLICY_VERSION,
      settings: {
        'CFG-08.split_window_days': 14,
        'CFG-08.duplicate_window_days': 7,
        'CFG-08.duplicate_amount_tolerance_percent': 1,
        'CFG-08.related_window_days': 30,
        'CFG-08.related_similarity_threshold': 0.6,
      },
    }),
    policy.evaluateRequestTransition({
      from: 'DRAFT',
      action: 'SUBMIT',
      actor: { isRequester: true, roles: [] },
    }),
    policy.resolveSettings(),
  ];
}

describe('determinism', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns identical results for identical inputs, whatever the real time is', () => {
    jest.useFakeTimers({ now: new Date('2020-01-01T00:00:00.000Z') });
    const first = JSON.stringify(runEveryRule(), (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    jest.setSystemTime(new Date('2035-06-30T12:34:56.000Z'));
    const second = JSON.stringify(runEveryRule(), (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    expect(second).toBe(first);
  });

  it('does not mutate its inputs', () => {
    const d = delegation();
    const before = JSON.stringify(d);
    policy.isDelegationEffective({ delegation: d, at: SUN_10 });
    expect(JSON.stringify(d)).toBe(before);
  });
});
