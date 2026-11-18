import * as contracts from '../index.js';
import {
  API_CATALOG,
  CreateDraftRequest,
  CreateDelegationFields,
  ENUMS,
  ErrorResponse,
  EVENTS,
  EVENT_TYPES,
  Money,
  PERMISSIONS,
  PERMISSION_NAMES,
  Quantity,
  REGULAR_ROLES,
  RequestNo,
  SENSITIVE_ROLES,
  StepDecisionRequest,
  parseEvent,
  permissionsOf,
  scopeOf,
} from '../index.js';

const uuid = '0193a5b2-7c4d-7e8f-9a0b-1c2d3e4f5a6b';
const draft = {
  projectId: uuid,
  departmentId: uuid,
  supplierId: uuid,
  title: 'Site cement',
  items: [{ description: 'Cement 50 kg', quantity: '10', unit: 'bag', unitPrice: '25.00' }],
};

describe('Money (numeric(14,2), SAR, VAT-inclusive)', () => {
  it.each(['0.00', '9999.99', '10000.00', '49999.99', '50000.00', '999999999999.99'])(
    'accepts %s, including every policy boundary (§5.1)',
    (value) => {
      expect(Money.safeParse(value).success).toBe(true);
    },
  );

  it.each(['', '10000', '10000.5', '10.001', '-1.00', '1e5', '01.00', '1000000000000.00', ' 1.00'])(
    'rejects %j',
    (value) => {
      expect(Money.safeParse(value).success).toBe(false);
    },
  );

  it('rejects JavaScript numbers (no floating point money)', () => {
    expect(Money.safeParse(10000).success).toBe(false);
  });

  it('quantity must be a positive decimal with up to 3 decimals', () => {
    expect(Quantity.safeParse('0.001').success).toBe(true);
    expect(Quantity.safeParse('0').success).toBe(false);
    expect(Quantity.safeParse('0.000').success).toBe(false);
    expect(Quantity.safeParse('1.0001').success).toBe(false);
  });

  it('request numbers are PR-YYYY-NNNNN and never match legacy numbers (ND-30)', () => {
    expect(RequestNo.safeParse('PR-2026-00042').success).toBe(true);
    expect(RequestNo.safeParse('PR-0044').success).toBe(false);
  });
});

describe('purchase request contracts (mandatory fields, server-computed totals)', () => {
  it('accepts a minimal draft and applies defaults', () => {
    const parsed = CreateDraftRequest.parse(draft);
    expect(parsed.requestedPriority).toBe('NORMAL');
    expect(parsed.quoteException).toBe('NONE');
  });

  it('rejects client-sent totals, status or number (strict input)', () => {
    for (const extra of [
      { totalAmount: '1.00' },
      { status: 'APPROVED' },
      { requestNo: 'PR-2026-00001' },
    ]) {
      expect(CreateDraftRequest.safeParse({ ...draft, ...extra }).success).toBe(false);
    }
  });

  it('requires at least one item, a title and valid item amounts', () => {
    expect(CreateDraftRequest.safeParse({ ...draft, items: [] }).success).toBe(false);
    expect(CreateDraftRequest.safeParse({ ...draft, title: '   ' }).success).toBe(false);
    const badItem = { ...draft.items[0], unitPrice: '25' };
    expect(CreateDraftRequest.safeParse({ ...draft, items: [badItem] }).success).toBe(false);
  });

  it.each([
    [{ requestedPriority: 'URGENT' }, 'urgencyReason'],
    [{ budgetExceeded: true }, 'budgetReason'],
    [{ quoteException: 'SOLE_SOURCE' }, 'quoteExceptionReason'],
  ])('%j requires %s', (extra, field) => {
    const result = CreateDraftRequest.safeParse({ ...draft, ...extra });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toContain(field);
  });

  it('a rejection always carries a reason (D-05)', () => {
    expect(StepDecisionRequest.safeParse({ version: 1, decision: 'REJECTED' }).success).toBe(false);
    expect(
      StepDecisionRequest.safeParse({ version: 1, decision: 'REJECTED', comment: 'Missing quote' })
        .success,
    ).toBe(true);
    expect(StepDecisionRequest.safeParse({ version: 1, decision: 'APPROVED' }).success).toBe(true);
  });

  it('delegations need an end after the start and PM delegations need projects (§7.5)', () => {
    const base = {
      delegateId: uuid,
      authority: 'FINANCE',
      startsAt: '2026-11-20T00:00:00Z',
      endsAt: '2026-11-25T00:00:00Z',
    };
    expect(CreateDelegationFields.safeParse(base).success).toBe(true);
    expect(CreateDelegationFields.safeParse({ ...base, endsAt: base.startsAt }).success).toBe(
      false,
    );
    expect(CreateDelegationFields.safeParse({ ...base, authority: 'PM' }).success).toBe(false);
    expect(
      CreateDelegationFields.safeParse({ ...base, authority: 'PM', projectIds: [uuid] }).success,
    ).toBe(true);
  });

  it('the error format carries a code, a message and the correlation id', () => {
    expect(
      ErrorResponse.safeParse({
        error: { code: 'VERSION_CONFLICT', message: 'The request changed', correlationId: 'cor_1' },
      }).success,
    ).toBe(true);
    expect(
      ErrorResponse.safeParse({ error: { code: 'TEAPOT', message: 'x', correlationId: 'c' } })
        .success,
    ).toBe(false);
  });
});

describe('permission catalog (§4, §8.2)', () => {
  const allGrantedRoles = new Set(
    PERMISSION_NAMES.flatMap((name) => Object.keys(PERMISSIONS[name].grants)),
  );

  it('covers exactly the eight roles of §4.2', () => {
    expect(ENUMS.Role).toHaveLength(8);
    expect([...allGrantedRoles].sort()).toEqual([...ENUMS.Role].sort());
  });

  it('ADMIN holds no financial permission (§4.4, goal 8)', () => {
    const financial = PERMISSION_NAMES.filter((name) => PERMISSIONS[name].financial);
    expect(financial.length).toBeGreaterThan(0);
    for (const name of financial) expect(scopeOf('ADMIN', name)).toBeUndefined();
  });

  it('DEPUTY_CEO never decides the CEO step by role (D-19)', () => {
    expect(scopeOf('DEPUTY_CEO', 'approvals.decide_ceo')).toBeUndefined();
    expect(scopeOf('CEO', 'approvals.decide_ceo')).toBe('all');
  });

  it('SENIOR_MANAGEMENT is a separate governance role (D-35, ND-09)', () => {
    expect(permissionsOf(['SENIOR_MANAGEMENT'])).toContain('delegations.approve');
    expect(permissionsOf(['DEPUTY_CEO'])).not.toContain('delegations.approve');
    expect(permissionsOf(['CEO'])).not.toContain('admin_requests.decide');
  });

  it('AUDITOR is read-only except the protected export and review notes (§8.2)', () => {
    const auditor = permissionsOf(['AUDITOR']);
    // OD-6 (approved 2026-11-18): the Auditor reviews records due for disposal and sets legal holds;
    // neither changes a business record.
    const allowedNonRead = [
      'audit.verify',
      'audit.export',
      'legacy.add_review_notes',
      'retention.review',
    ];
    for (const name of auditor) {
      expect(name.endsWith('.read') || allowedNonRead.includes(name)).toBe(true);
    }
  });

  it('every financial decision and every governance approval needs step-up (§14.3)', () => {
    for (const name of [
      'approvals.decide_pm',
      'approvals.decide_finance',
      'approvals.decide_ceo',
      'requests.cancel_approved',
      'delegations.approve',
      'delegations.end_early',
      'admin_requests.decide',
      'suppliers.approve',
      'suppliers.suspend',
      'projects.assign_managers',
      'audit.export',
      'settings.manage',
    ] as const) {
      expect(PERMISSIONS[name].stepUp).toBe(true);
    }
  });

  it('roles are split into regular and sensitive with no overlap (D-36)', () => {
    expect([...REGULAR_ROLES, ...SENSITIVE_ROLES].sort()).toEqual([...ENUMS.Role].sort());
  });
});

describe('API catalog (§23.3)', () => {
  const exported = contracts as Record<string, unknown>;

  it('has unique method + path pairs', () => {
    const keys = API_CATALOG.map((e) => `${e.method} ${e.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(API_CATALOG.map((e) => [`${e.method} ${e.path}`, e] as const))(
    '%s has an owner, a known permission and existing contracts',
    (_key, endpoint) => {
      // Roadmap phase ids: F2, B1, … and the AI phases (AI1, AG1, …).
      expect(endpoint.owner).toMatch(/^([A-Z]|AI|AG)\d$/);
      expect(endpoint.module.length).toBeGreaterThan(0);
      if (endpoint.access.kind === 'permission') {
        expect(PERMISSION_NAMES).toContain(endpoint.access.permission);
      }
      for (const name of [endpoint.request, endpoint.response]) {
        if (name !== undefined) expect(exported[name]).toBeDefined();
      }
    },
  );

  it('integration endpoints live under /integrations/v1 and only there', () => {
    for (const e of API_CATALOG) {
      expect(e.access.kind === 'integration').toBe(e.path.startsWith('/integrations/v1/'));
    }
  });

  it('step decisions are resolved per step, not by role', () => {
    const decision = API_CATALOG.find((e) => e.path === '/api/approvals/steps/{stepId}/decision');
    expect(decision?.access.kind).toBe('step_authority');
  });
});

describe('event catalog (§12.5)', () => {
  const envelope = (type: string, data: Record<string, unknown>) => ({
    event_id: uuid,
    event_type: type,
    event_version: 1,
    occurred_at: '2026-11-12T08:15:30Z',
    correlation_id: 'cor_8a1f29',
    causation_id: null,
    priority: 'normal',
    expires_at: null,
    data_classification: 'internal',
    recipients: [
      { user_id: uuid, name: 'Approver', email: 'approver@example.com', role_in_event: 'approver' },
    ],
    links: { primary: 'https://naqsh.example/requests/PR-2026-00042' },
    data,
  });

  it('names follow <entity>.<past_action> and every event has a version', () => {
    for (const type of EVENT_TYPES) {
      expect(type).toMatch(/^[a-z_]+(\.[a-z_]+)+$/);
      expect(EVENTS[type].version).toBeGreaterThanOrEqual(1);
    }
  });

  it('parses a valid approval.step_assigned event', () => {
    const event = parseEvent(
      envelope('approval.step_assigned', {
        request_no: 'PR-2026-00042',
        title: 'Site cement',
        total_amount: '12500.00',
        step_label: 'Finance',
        priority: 'NORMAL',
        acting_for: null,
      }),
    );
    expect(event.event_type).toBe('approval.step_assigned');
  });

  it('rejects unknown types, wrong versions and invalid data', () => {
    expect(() => parseEvent(envelope('request.exploded', {}))).toThrow();
    expect(() =>
      parseEvent({
        ...envelope('request.approved', { request_no: 'PR-2026-00042', title: 't' }),
        event_version: 2,
      }),
    ).toThrow(/Unsupported version/);
    expect(() =>
      parseEvent(envelope('request.approved', { request_no: 'PR-0044', title: 't' })),
    ).toThrow();
  });

  it('attachment.accepted carries no file name or content (§12.5)', () => {
    expect(Object.keys(EVENTS['attachment.accepted'].data.shape).sort()).toEqual([
      'attachment_id',
      'category',
      'request_id',
    ]);
  });
});
