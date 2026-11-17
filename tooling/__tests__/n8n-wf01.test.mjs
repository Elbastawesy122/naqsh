// WF-01 Code-node logic, executed outside n8n with the same globals ($input, $). Covers every
// catalogued event type: email events render Arabic RTL mail from the CLAIM response only;
// ack-only events produce no email; unknown types and versions fail the execution.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from '../dev/env.mjs';

const source = (name) => readFileSync(join(repoRoot, 'n8n', 'src', 'code', name), 'utf8');
const runCode = (name, globals) => {
  // Runs the Code-node body exactly as n8n does (a function body with $input and $ in scope).
  const fn = new Function('$input', '$', `return (() => {${source(name)}\n})();`);
  return fn(globals.$input, globals.$);
};

const EVENT_ID = '0b6c1f0e-7a1e-4c55-9a51-3e8f2d7c9a10';
const USER = '11111111-1111-4111-8111-111111111111';
const validate = (body) =>
  runCode('wf01-validate.js', {
    $input: { first: () => ({ json: {} }) },
    $: (node) => {
      if (node !== 'Webhook') throw new Error(`unexpected node ${node}`);
      return { first: () => ({ json: { body } }) };
    },
  });
const envelope = (event_type, extra = {}) => ({
  event_id: EVENT_ID,
  event_type,
  event_version: 1,
  recipients: [{ user_id: USER, name: 'x', email: 'attacker@evil.example', role_in_event: 'r' }],
  data: {},
  ...extra,
});

const SAMPLE_DATA = {
  'request.submitted': {
    request_no: 'PR-2026-00042',
    title: 'أجهزة',
    project_name: 'مشروع أ',
    total_amount: '1500.00',
    chain: [],
    priority: 'normal',
  },
  'approval.step_assigned': {
    request_no: 'PR-2026-00042',
    title: 'أجهزة',
    total_amount: '1500.00',
    step_label: 'المدير المالي',
    priority: 'normal',
    acting_for: null,
  },
  'request.approved': { request_no: 'PR-2026-00042', title: 'أجهزة' },
  'request.rejected': {
    request_no: 'PR-2026-00042',
    title: 'أجهزة',
    step_label: 'المدير المالي',
    reason: '<script>x</script> سعر مرتفع',
  },
  'request.withdrawn': {
    request_no: 'PR-2026-00042',
    title: 'أجهزة',
    cancelled_after_approval: false,
    reason: null,
  },
  'request.cancelled': {
    request_no: 'PR-2026-00042',
    title: 'أجهزة',
    cancelled_after_approval: true,
    reason: 'إلغاء المشروع',
  },
  'request.resubmitted': { request_no: 'PR-2026-00042', cycle_no: 2 },
  'request.blocked': { request_no: 'PR-2026-00042', block_reason: 'SUPPLIER_SUSPENDED' },
  'approval.reminder_due': {
    request_no: 'PR-2026-00042',
    step_label: 'مدير المشروع',
    waiting_since: '2026-11-10T08:00:00Z',
    reminder_no: 1,
  },
  'approval.step_escalated': {
    request_no: 'PR-2026-00042',
    step_label: 'مدير المشروع',
    waiting_hours: 72,
    escalation_level: 1,
  },
  'delegation.activated': {
    delegation_id: USER,
    authority: 'FINANCE',
    starts_at: '2026-11-10T00:00:00Z',
    ends_at: '2026-11-20T00:00:00Z',
    ended_reason: null,
  },
  'delegation.expiring_soon': {
    delegation_id: USER,
    authority: 'CEO',
    starts_at: '2026-11-10T00:00:00Z',
    ends_at: '2026-11-20T00:00:00Z',
    ended_reason: null,
  },
  'delegation.ended': {
    delegation_id: USER,
    authority: 'PM',
    starts_at: '2026-11-10T00:00:00Z',
    ends_at: '2026-11-20T00:00:00Z',
    ended_reason: 'ENDED_EARLY',
  },
  'supplier.pending_approval': { supplier_id: USER, name: 'مورد' },
  'supplier.suspended': { supplier_id: USER, name: 'مورد' },
  'review_flag.created': {
    flag_type: 'POSSIBLE_SPLIT',
    request_no: 'PR-2026-00042',
    related_request_no: 'PR-2026-00041',
  },
  'integration.event_dead': {
    event_type: 'request.approved',
    event_id: EVENT_ID,
    last_error: 'HTTP 503',
  },
  'audit.daily_pin': {
    pin_date: '2026-11-17',
    last_seq: '42',
    last_hash: 'a'.repeat(64),
    chain_valid: true,
  },
};

const render = (event_type, data, extra = {}) =>
  runCode('wf01-render.js', {
    $input: {
      all: () => [
        {
          json: {
            status: 'claimed',
            delivery_id: '22222222-2222-4222-8222-222222222222',
            recipient: { name: 'سارة', email: 'delivered@resend.dev' },
            event: {
              event_id: EVENT_ID,
              event_type,
              event_version: 1,
              priority: 'normal',
              links: { primary: 'https://naqsh.example/requests/PR-2026-00042' },
              data,
              ...extra,
            },
          },
          pairedItem: { item: 0 },
        },
      ],
    },
  });

describe('WF-01 validate', () => {
  it.each(Object.keys(SAMPLE_DATA))('fans %s out to one item per recipient', (type) => {
    expect(validate(envelope(type))).toEqual([
      { json: { kind: 'email', event_id: EVENT_ID, recipient: USER } },
    ]);
  });

  it('acknowledges attachment.accepted without email', () => {
    expect(validate(envelope('attachment.accepted', { recipients: [] }))[0].json.kind).toBe('ack');
  });

  it('routes report.period_closed to WF-02, one item per recipient', () => {
    expect(validate(envelope('report.period_closed'))).toEqual([
      { json: { kind: 'report', event_id: EVENT_ID, recipient: USER } },
    ]);
  });

  it('fails on unknown types, unsupported versions and malformed envelopes', () => {
    expect(() => validate(envelope('request.exploded'))).toThrow(/Unknown event_type/);
    expect(() => validate(envelope('request.approved', { event_version: 2 }))).toThrow(
      /Unsupported/,
    );
    expect(() => validate(envelope('request.approved', { event_id: 'x' }))).toThrow(/event_id/);
    expect(() => validate(envelope('request.approved', { recipients: 'x' }))).toThrow(/recipients/);
    expect(() => validate(envelope('request.approved', { recipients: undefined }))).toThrow(
      /recipients/,
    );
    expect(() => validate(envelope('request.exploded', { recipients: [] }))).toThrow(/Unknown/);
  });

  it.each(['audit.daily_pin', 'supplier.pending_approval', 'report.period_closed'])(
    'acknowledges %s with no recipients (no role holder yet) instead of failing',
    (type) => {
      expect(validate(envelope(type, { recipients: [] }))).toEqual([
        { json: { kind: 'ack', event_id: EVENT_ID, event_type: type, reason: 'no_recipients' } },
      ]);
    },
  );

  it('deduplicates recipients', () => {
    const r = { user_id: USER, name: 'x', email: 'a@b.c', role_in_event: 'r' };
    expect(validate(envelope('request.approved', { recipients: [r, r] }))).toHaveLength(1);
  });
});

describe('WF-01 render', () => {
  it.each(Object.entries(SAMPLE_DATA))('renders %s as Arabic RTL mail', (type, data) => {
    const [out] = render(type, data);
    expect(out.json.to).toBe('delivered@resend.dev'); // from the claim, never the webhook body
    expect(out.json.subject).toMatch(/^نقش \| /);
    expect(out.json.html).toContain('dir="rtl"');
    expect(out.json.html).toContain('https://naqsh.example/requests/PR-2026-00042');
    expect(out.json.text).not.toContain('undefined');
    expect(out.json.html).not.toContain('undefined');
    expect(out.json.idempotency_key).toContain(EVENT_ID);
  });

  it('escapes HTML in event data', () => {
    const [out] = render('request.rejected', SAMPLE_DATA['request.rejected']);
    expect(out.json.html).not.toContain('<script>');
    expect(out.json.html).toContain('&lt;script&gt;');
  });

  it('drops a non-http link', () => {
    const [out] = render('request.approved', SAMPLE_DATA['request.approved'], {
      links: { primary: 'javascript:alert(1)' },
    });
    expect(out.json.html).not.toContain('javascript:');
  });

  it('marks urgent events', () => {
    const [out] = render('approval.step_assigned', SAMPLE_DATA['approval.step_assigned'], {
      priority: 'urgent',
    });
    expect(out.json.html).toContain('عاجل');
  });
});

describe('WF-02 render report', () => {
  const report = {
    period: 'weekly-2026-W45',
    generated_at: '2026-11-15T05:10:00Z',
    by_status: [{ status: 'APPROVED', count: 3, total_amount: '4500.00' }],
    by_project: [{ project_code: 'P-1', count: 3, total_amount: '4500.00' }],
    average_approval_hours: 12.5,
    overdue_steps: 1,
    budget_exceeded_count: 0,
    quote_exception_count: 2,
  };
  const claim = {
    status: 'claimed',
    delivery_id: '22222222-2222-4222-8222-222222222222',
    recipient: { name: 'سارة', email: 'delivered@resend.dev' },
    event: {
      event_id: EVENT_ID,
      event_type: 'report.period_closed',
      event_version: 1,
      priority: 'normal',
      links: { primary: 'https://naqsh.example/reports' },
      data: { period: 'weekly-2026-W45' },
    },
  };
  it('renders aggregates in Arabic RTL from the fetched figures', () => {
    // Code-node body in "Run Once for Each Item" mode: $json is the item, $ reads other nodes.
    const fn = new Function(
      '$json',
      '$',
      `return (() => {${source('wf02-render-report.js')}\n})();`,
    );
    const out = fn(report, () => ({ item: { json: claim } }));
    expect(out.json.to).toBe('delivered@resend.dev');
    expect(out.json.subject).toContain('التقرير الأسبوعي');
    expect(out.json.html).toContain('dir="rtl"');
    expect(out.json.html).toContain('معتمد');
    expect(out.json.html).toContain('4500.00');
    expect(out.json.html).not.toContain('undefined');
  });
});

describe('WF-03 alerts', () => {
  it('fans out one item per (alert, recipient)', () => {
    const out = runCode('wf03-fanout.js', {
      $input: {
        first: () => ({
          json: {
            items: [
              {
                alert_key: 'alert:outbox_dead:0',
                recipients: [{ user_id: 'a' }, { user_id: 'b' }],
              },
              { alert_key: 'alert:review_flags_open:1', recipients: [{ user_id: 'c' }] },
            ],
          },
        }),
      },
    });
    expect(out.map((o) => o.json)).toEqual([
      { alert_key: 'alert:outbox_dead:0', recipient: 'a' },
      { alert_key: 'alert:outbox_dead:0', recipient: 'b' },
      { alert_key: 'alert:review_flags_open:1', recipient: 'c' },
    ]);
  });

  it('renders an alert, escaping the summary', () => {
    const [out] = runCode('wf03-render-alert.js', {
      $input: {
        all: () => [
          {
            json: {
              status: 'claimed',
              delivery_id: 'd1',
              recipient: { name: 'مدير', email: 'delivered@resend.dev' },
              alert: {
                alert_key: 'alert:outbox_dead:0',
                type: 'OUTBOX_DEAD',
                summary: '<b>3</b> إشعارات',
              },
            },
            pairedItem: { item: 0 },
          },
        ],
      },
    });
    expect(out.json.subject).toContain('إشعارات تعذّر توصيلها');
    expect(out.json.html).toContain('&lt;b&gt;3');
    expect(out.json.idempotency_key).toContain('alert:outbox_dead:0');
  });
});

describe('WF-04 failure record', () => {
  it('builds the /failures body from the error trigger without input data', () => {
    const [out] = runCode('wf04-failure.js', {
      $: () => ({
        first: () => ({
          json: {
            execution: {
              id: '991',
              lastNodeExecuted: 'Send via Resend',
              error: { message: 'boom' },
            },
            workflow: { name: 'Naqsh WF-01 Notification Dispatcher' },
          },
        }),
      }),
    });
    expect(out.json).toMatchObject({
      workflow_name: 'Naqsh WF-01 Notification Dispatcher',
      execution_id: '991',
      failed_node: 'Send via Resend',
      error_message: 'boom',
    });
  });
});
