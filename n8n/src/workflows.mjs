// Source of the n8n workflow exports (N1, N2; §12.2, §18.2). `node n8n/build.mjs` writes
// n8n/workflows/*.json; CI checks the committed files equal this output (`pnpm check:n8n-workflows`).
//
// Exports carry NO secrets and NO instance ids. Placeholders resolved by n8n/deploy.mjs:
//   @credential:<name>  → the id of the n8n credential with that name
//   @config:<key>       → a deploy-time setting (NAQSH_API_BASE, MAIL_FROM)
//   @workflow:<name>    → the id of the Naqsh workflow with that name
//
// Every workflow: claim before each message (dedup), Resend Idempotency-Key, retries on the HTTP
// nodes, failure → execution error → (WF-01) webhook 500 → backend retry, and errors → WF-04.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const code = (name) => readFileSync(join(here, 'code', name), 'utf8');

export const CREDENTIALS = {
  webhookToken: 'Naqsh WF-01 Webhook Token',
  naqshApi: 'Naqsh Integration API',
  resend: 'Resend API',
  // EX-13 (approved 2026-11-18): header x-api-key, created by deploy.mjs --ai from ANTHROPIC_API_KEY.
  anthropic: 'Naqsh Anthropic API',
};
export const NAMES = {
  wf01: 'Naqsh WF-01 Notification Dispatcher',
  wf02: 'Naqsh WF-02 Periodic Reports',
  wf03: 'Naqsh WF-03 Exceptions Monitor',
  wf04: 'Naqsh WF-04 Error Handler',
  wf05: 'Naqsh WF-05 Document Intelligence',
  wf06: 'Naqsh WF-06 Compliance Review',
  wf07: 'Naqsh WF-07 Procurement Assistant',
  wf08: 'Naqsh WF-08 Insights',
};
const cred = (name) => ({ httpHeaderAuth: { id: `@credential:${name}`, name } });
const API = "$('Config').first().json.naqsh_api_base";

/** Deterministic node ids per workflow. */
const ids = (wf) => {
  let n = 0;
  return () => `b7d0b0a1-${wf}${String(++n).padStart(2, '0')}-4000-8000-0000000000${wf}`;
};

const configNode = (id, position) => ({
  id: id(),
  name: 'Config',
  type: 'n8n-nodes-base.set',
  typeVersion: 3.4,
  position,
  parameters: {
    mode: 'manual',
    includeOtherFields: false,
    assignments: {
      assignments: [
        { id: 'c1', name: 'naqsh_api_base', type: 'string', value: '@config:NAQSH_API_BASE' },
        { id: 'c2', name: 'mail_from', type: 'string', value: '@config:MAIL_FROM' },
        // Until EX-08 Resend delivers only to approved addresses; "*" once the domain is verified.
        { id: 'c3', name: 'mail_allowlist', type: 'string', value: '@config:MAIL_ALLOWLIST' },
      ],
    },
    options: {},
  },
});

const ifEquals = (id, name, position, leftValue, rightValue) => ({
  id: id(),
  name,
  type: 'n8n-nodes-base.if',
  typeVersion: 2.2,
  position,
  parameters: {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [
        {
          id: `${name}-c`,
          leftValue,
          rightValue,
          operator: { type: 'string', operation: 'equals' },
        },
      ],
      combinator: 'and',
    },
    options: {},
  },
});

const apiCall = (id, name, position, { method, path, body }) => ({
  id: id(),
  name,
  type: 'n8n-nodes-base.httpRequest',
  typeVersion: 4.2,
  position,
  retryOnFail: true,
  maxTries: 3,
  waitBetweenTries: 2000,
  parameters: {
    method,
    url: `={{ ${API} }}/integrations/v1${path}`,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: body } : {}),
    options: { timeout: 10_000 },
  },
  credentials: cred(CREDENTIALS.naqshApi),
});

const codeNode = (id, name, position, file, mode = 'runOnceForAllItems') => ({
  id: id(),
  name,
  type: 'n8n-nodes-base.code',
  typeVersion: 2,
  position,
  parameters: { mode, jsCode: code(file) },
});

const ALLOWED =
  "={{ String($('Config').first().json.mail_allowlist).trim() === '*' || String($('Config').first().json.mail_allowlist).toLowerCase().split(',').map((s) => s.trim()).includes(String($json.to).toLowerCase()) ? 'yes' : 'no' }}";

/**
 * After the node named `render` (delivery_id/to/subject/html/text/idempotency_key):
 *   Recipient allowed? ─ no  → Record skipped (EX-08 pending; the run completes, no retry storm)
 *                      └ yes → Send via Resend → Record sent | Record failed [→ Fail execution]
 * `failOnError`: WF-01/02 fail the run so the backend retries the event; WF-03 doesn't (its alert is
 * re-claimed on the next cycle), which also keeps WF-04 from feeding WF-03 a new failure each time.
 */
const sendChain = (id, x, y, render, { failOnError = true } = {}) => ({
  nodes: [
    ifEquals(id, 'Recipient allowed?', [x - 220, y + 200], ALLOWED, 'yes'),
    apiCall(id, 'Record skipped', [x, y + 300], {
      method: 'POST',
      path: `/deliveries/{{ $('${render}').item.json.delivery_id }}/result`,
      body: "={{ JSON.stringify({ status: 'failed', error: 'EX-08 pending: email to this recipient is not enabled yet' }) }}",
    }),
    {
      id: id(),
      name: 'Send via Resend',
      type: 'n8n-nodes-base.httpRequest',
      typeVersion: 4.2,
      position: [x, y],
      retryOnFail: true,
      maxTries: 2,
      waitBetweenTries: 3000,
      onError: 'continueErrorOutput',
      parameters: {
        method: 'POST',
        url: 'https://api.resend.com/emails',
        authentication: 'genericCredentialType',
        genericAuthType: 'httpHeaderAuth',
        sendHeaders: true,
        headerParameters: {
          parameters: [{ name: 'Idempotency-Key', value: '={{ $json.idempotency_key }}' }],
        },
        sendBody: true,
        specifyBody: 'json',
        jsonBody:
          "={{ JSON.stringify({ from: $('Config').first().json.mail_from, to: [$json.to], subject: $json.subject, html: $json.html, text: $json.text }) }}",
        options: { timeout: 15_000 },
      },
      credentials: cred(CREDENTIALS.resend),
    },
    apiCall(id, 'Record sent', [x + 220, y - 100], {
      method: 'POST',
      path: `/deliveries/{{ $('${render}').item.json.delivery_id }}/result`,
      body: "={{ JSON.stringify({ status: 'sent', provider_message_id: String($json.id) }) }}",
    }),
    apiCall(id, 'Record failed', [x + 220, y + 100], {
      method: 'POST',
      path: `/deliveries/{{ $('${render}').item.json.delivery_id }}/result`,
      body: "={{ JSON.stringify({ status: 'failed', error: String(($json.error && $json.error.message) || 'Resend send failed').slice(0, 900) }) }}",
    }),
    ...(failOnError
      ? [
          {
            id: id(),
            name: 'Fail execution',
            type: 'n8n-nodes-base.stopAndError',
            typeVersion: 1,
            position: [x + 440, y + 100],
            parameters: { errorMessage: 'Resend delivery failed; it will be retried' },
          },
        ]
      : []),
  ],
  connections: {
    [render]: { main: [[{ node: 'Recipient allowed?', type: 'main', index: 0 }]] },
    'Recipient allowed?': {
      main: [
        [{ node: 'Send via Resend', type: 'main', index: 0 }],
        [{ node: 'Record skipped', type: 'main', index: 0 }],
      ],
    },
    'Send via Resend': {
      main: [
        [{ node: 'Record sent', type: 'main', index: 0 }],
        [{ node: 'Record failed', type: 'main', index: 0 }],
      ],
    },
    ...(failOnError
      ? { 'Record failed': { main: [[{ node: 'Fail execution', type: 'main', index: 0 }]] } }
      : {}),
  },
});

const link = (to) => ({ main: [[{ node: to, type: 'main', index: 0 }]] });
const branch = (to) => ({ main: [[{ node: to, type: 'main', index: 0 }], []] });
// §12.6 hardening: keep failed executions (pruned by the instance), not successful ones.
const settings = (errorWorkflow = true) => ({
  executionOrder: 'v1',
  saveDataSuccessExecution: 'none',
  saveDataErrorExecution: 'all',
  saveManualExecutions: false,
  callerPolicy: 'workflowsFromSameOwner',
  ...(errorWorkflow ? { errorWorkflow: `@workflow:${NAMES.wf04}` } : {}),
});
const CLAIM_EVENT_BODY = (source) =>
  `={{ JSON.stringify({ event_id: ${source}.event_id, recipient: ${source}.recipient, channel: 'email' }) }}`;

// ---------------------------------------------------------------------------------------------
// WF-01 Notification Dispatcher (N1): one signed event per webhook call.
const wf01 = (() => {
  const id = ids('01');
  const send = sendChain(id, 1540, 100, 'Render email');
  return {
    name: NAMES.wf01,
    nodes: [
      {
        id: id(),
        name: 'Webhook',
        type: 'n8n-nodes-base.webhook',
        typeVersion: 2,
        position: [0, 300],
        webhookId: 'naqsh-wf01',
        parameters: {
          httpMethod: 'POST',
          path: 'naqsh-wf01',
          authentication: 'headerAuth',
          responseMode: 'lastNode',
          responseData: 'noData',
          options: {},
        },
        credentials: cred(CREDENTIALS.webhookToken),
      },
      configNode(id, [220, 300]),
      codeNode(id, 'Validate event', [440, 300], 'wf01-validate.js'),
      ifEquals(id, 'Needs email?', [660, 300], '={{ $json.kind }}', 'email'),
      apiCall(id, 'Claim delivery', [880, 200], {
        method: 'POST',
        path: '/deliveries/claim',
        body: CLAIM_EVENT_BODY('$json'),
      }),
      ifEquals(id, 'Claimed?', [1100, 200], '={{ $json.status }}', 'claimed'),
      codeNode(id, 'Render email', [1320, 100], 'wf01-render.js'),
      ...send.nodes,
      ifEquals(id, 'Period report?', [880, 420], '={{ $json.kind }}', 'report'),
      {
        id: id(),
        name: 'Run WF-02',
        type: 'n8n-nodes-base.executeWorkflow',
        typeVersion: 1.3,
        position: [1100, 420],
        parameters: {
          workflowId: { __rl: true, mode: 'id', value: `@workflow:${NAMES.wf02}` },
          options: { waitForSubWorkflow: true },
        },
      },
    ],
    connections: {
      Webhook: link('Config'),
      Config: link('Validate event'),
      'Validate event': link('Needs email?'),
      'Needs email?': {
        main: [
          [{ node: 'Claim delivery', type: 'main', index: 0 }],
          [{ node: 'Period report?', type: 'main', index: 0 }],
        ],
      },
      'Period report?': branch('Run WF-02'),
      'Claim delivery': link('Claimed?'),
      'Claimed?': branch('Render email'),
      ...send.connections,
    },
    settings: settings(),
  };
})();

// ---------------------------------------------------------------------------------------------
// WF-02 Periodic Reports (N2): started by WF-01 for report.period_closed, one item per recipient.
// The backend decides when a period closes (CFG-13); WF-02 fetches the aggregate figures.
const wf02 = (() => {
  const id = ids('02');
  const send = sendChain(id, 1320, 300, 'Render report');
  return {
    name: NAMES.wf02,
    nodes: [
      {
        id: id(),
        name: 'From WF-01',
        type: 'n8n-nodes-base.executeWorkflowTrigger',
        typeVersion: 1.2,
        position: [0, 300],
        parameters: { inputSource: 'passthrough' },
      },
      configNode(id, [220, 300]),
      // Config replaced $json, so the claim reads the trigger items explicitly.
      apiCall(id, 'Claim delivery', [440, 300], {
        method: 'POST',
        path: '/deliveries/claim',
        body: CLAIM_EVENT_BODY("$('From WF-01').item.json"),
      }),
      ifEquals(id, 'Claimed?', [660, 300], '={{ $json.status }}', 'claimed'),
      apiCall(id, 'Fetch report', [880, 300], {
        method: 'GET',
        path: '/reports/{{ $json.event.data.period }}',
      }),
      codeNode(id, 'Render report', [1100, 300], 'wf02-render-report.js', 'runOnceForEachItem'),
      ...send.nodes,
    ],
    connections: {
      'From WF-01': link('Config'),
      Config: link('Claim delivery'),
      'Claim delivery': link('Claimed?'),
      'Claimed?': branch('Fetch report'),
      'Fetch report': link('Render report'),
      ...send.connections,
    },
    settings: settings(),
  };
})();

// ---------------------------------------------------------------------------------------------
// WF-03 Exceptions Monitor (N2): every 15 minutes, the alerts the backend says are due.
const wf03 = (() => {
  const id = ids('03');
  const send = sendChain(id, 1540, 300, 'Render alert', { failOnError: false });
  return {
    name: NAMES.wf03,
    nodes: [
      {
        id: id(),
        name: 'Every 15 minutes',
        type: 'n8n-nodes-base.scheduleTrigger',
        typeVersion: 1.2,
        position: [0, 300],
        parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 15 }] } },
      },
      configNode(id, [220, 300]),
      apiCall(id, 'Fetch exceptions', [440, 300], { method: 'GET', path: '/exceptions' }),
      codeNode(id, 'Fan out alerts', [660, 300], 'wf03-fanout.js'),
      apiCall(id, 'Claim alert', [880, 300], {
        method: 'POST',
        path: '/deliveries/claim',
        body: "={{ JSON.stringify({ alert_key: $json.alert_key, recipient: $json.recipient, channel: 'email' }) }}",
      }),
      ifEquals(id, 'Claimed?', [1100, 300], '={{ $json.status }}', 'claimed'),
      codeNode(id, 'Render alert', [1320, 300], 'wf03-render-alert.js'),
      ...send.nodes,
    ],
    connections: {
      'Every 15 minutes': link('Config'),
      Config: link('Fetch exceptions'),
      'Fetch exceptions': link('Fan out alerts'),
      'Fan out alerts': link('Claim alert'),
      'Claim alert': link('Claimed?'),
      'Claimed?': branch('Render alert'),
      ...send.connections,
    },
    settings: settings(),
  };
})();

// ---------------------------------------------------------------------------------------------
// WF-04 Error Handler (N2): error workflow of WF-01..03. Records the failure in Naqsh, which tells
// Admins in-app at once and alerts them by email through WF-03 (WORKFLOW_FAILED).
const wf04 = (() => {
  const id = ids('04');
  return {
    name: NAMES.wf04,
    nodes: [
      {
        id: id(),
        name: 'On workflow error',
        type: 'n8n-nodes-base.errorTrigger',
        typeVersion: 1,
        position: [0, 300],
        parameters: {},
      },
      configNode(id, [220, 300]),
      codeNode(id, 'Build failure record', [440, 300], 'wf04-failure.js'),
      apiCall(id, 'Record failure', [660, 300], {
        method: 'POST',
        path: '/failures',
        body: '={{ JSON.stringify($json) }}',
      }),
    ],
    connections: {
      'On workflow error': link('Config'),
      Config: link('Build failure record'),
      'Build failure record': link('Record failure'),
    },
    settings: settings(false),
  };
})();

// ---------------------------------------------------------------------------------------------
// AI capabilities AG1–AG4 (WF-05..08). EX-13 approved 2026-11-18: Anthropic `claude-haiku-5-5`,
// called through the Messages API (HTTP Request node, credential in n8n only). EX-18: the backend
// enforces the USD 5/month global cap and per-capability caps; a workflow only runs what the
// backend hands it (empty work list = nothing to do, including when a capability is off).
// Every workflow: reserve a run first (refused = stop), send only the minimum context, hand the
// output to the backend as a suggestion (it validates and stores only schema-valid output), and
// record the run's token counts (the backend prices them).
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

const aiConfigNode = (id, position, parseMode) => {
  const node = configNode(id, position);
  node.parameters.assignments.assignments.push({
    id: 'c4',
    name: 'parse_mode',
    type: 'string',
    value: parseMode,
  });
  return node;
};

const callClaude = (id, position, { continueOnError }) => ({
  id: id(),
  name: 'Call Claude',
  type: 'n8n-nodes-base.httpRequest',
  typeVersion: 4.2,
  position,
  retryOnFail: true,
  maxTries: 2,
  waitBetweenTries: 5000,
  ...(continueOnError ? { onError: 'continueRegularOutput' } : {}),
  parameters: {
    method: 'POST',
    url: ANTHROPIC_URL,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendHeaders: true,
    headerParameters: { parameters: [{ name: 'anthropic-version', value: '2023-06-01' }] },
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={{ JSON.stringify($json.anthropic_body) }}',
    options: { timeout: 120_000 },
  },
  credentials: cred(CREDENTIALS.anthropic),
});

const codeNodeInline = (id, name, position, jsCode, mode = 'runOnceForAllItems') => ({
  id: id(),
  name,
  type: 'n8n-nodes-base.code',
  typeVersion: 2,
  position,
  parameters: { mode, jsCode },
});

const SPLIT_WORK = [
  "// Fan the backend's work list out to one item per subject, stamping the start time.",
  'return ($input.first().json.items || []).map((item) => ({ json: { ...item, started_ms: Date.now() } }));',
  '',
].join('\n');

/**
 * Polling capability: work list -> reserve -> (fetch file) -> Claude -> parse -> suggestion -> result.
 * `subject` is the work-item field holding the subject id.
 */
const aiPoller = (spec) => {
  const id = ids(spec.wf);
  const run = "$('Reserve run').item.json.run_id";
  const work = "$('Split work').item.json";
  const workflowLabel = `wf-${spec.wf}`;
  const nodes = [
    {
      id: id(),
      name: 'Schedule',
      type: 'n8n-nodes-base.scheduleTrigger',
      typeVersion: 1.2,
      position: [0, 300],
      parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: spec.minutes }] } },
    },
    aiConfigNode(id, [200, 300], 'json'),
    apiCall(id, 'Fetch work', [400, 300], { method: 'GET', path: spec.workPath }),
    codeNodeInline(id, 'Split work', [600, 300], SPLIT_WORK),
    {
      ...apiCall(id, 'Reserve run', [800, 300], {
        method: 'POST',
        path: '/ai/runs',
        body: `={{ JSON.stringify({ capability: '${spec.capability}', workflow: '${workflowLabel}', prompt_version: '${spec.promptVersion}', model: 'claude-haiku-5-5', correlation_id: String(${work}.${spec.subject}) }) }}`,
      }),
      // 403 = unavailable (switch or cap) between listing and reserving: skip quietly.
      onError: 'continueRegularOutput',
      retryOnFail: false,
    },
    ifEquals(id, 'Reserved?', [1000, 300], "={{ $json.run_id ? 'yes' : 'no' }}", 'yes'),
    ...(spec.fetchFile
      ? [
          apiCall(id, 'Fetch file', [1200, 200], {
            method: 'GET',
            path: `/ai/attachments/{{ ${work}.attachment_id }}/content`,
          }),
        ]
      : []),
    codeNode(id, 'Build request', [1400, 200], spec.buildFile, 'runOnceForEachItem'),
    callClaude(id, [1600, 200], { continueOnError: true }),
    codeNode(id, 'Parse reply', [1800, 200], 'ai-parse.js', 'runOnceForEachItem'),
    ifEquals(id, 'Usable?', [2000, 200], "={{ $json.ok ? 'yes' : 'no' }}", 'yes'),
    {
      ...apiCall(id, 'Record suggestion', [2200, 100], {
        method: 'POST',
        path: '/ai/suggestions',
        body: `={{ JSON.stringify({ run_id: ${run}, subject_type: '${spec.subjectType}', subject_id: String(${work}.${spec.subject}), payload: $('Parse reply').item.json.payload }) }}`,
      }),
      // A schema mismatch answers 400 and marks the run OUTPUT_REJECTED; still record its numbers.
      onError: 'continueRegularOutput',
      retryOnFail: false,
    },
    {
      ...apiCall(id, 'Record success', [2400, 100], {
        method: 'POST',
        path: `/ai/runs/{{ ${run} }}/result`,
        body: `={{ JSON.stringify({ status: 'SUCCEEDED', duration_ms: Math.max(0, Date.now() - ${work}.started_ms), input_tokens: $('Parse reply').item.json.input_tokens, output_tokens: $('Parse reply').item.json.output_tokens }) }}`,
      }),
      // 409 when the run was already closed as OUTPUT_REJECTED: nothing more to record.
      onError: 'continueRegularOutput',
    },
    {
      ...apiCall(id, 'Record failure', [2200, 300], {
        method: 'POST',
        path: `/ai/runs/{{ ${run} }}/result`,
        body: "={{ JSON.stringify({ status: 'FAILED', duration_ms: 0, input_tokens: $json.input_tokens || 0, output_tokens: $json.output_tokens || 0, error_code: $json.error_code || 'unknown' }) }}",
      }),
      onError: 'continueRegularOutput',
    },
  ];
  const connections = {
    Schedule: link('Config'),
    Config: link('Fetch work'),
    'Fetch work': link('Split work'),
    'Split work': link('Reserve run'),
    'Reserve run': link('Reserved?'),
    'Reserved?': branch(spec.fetchFile ? 'Fetch file' : 'Build request'),
    ...(spec.fetchFile ? { 'Fetch file': link('Build request') } : {}),
    'Build request': link('Call Claude'),
    'Call Claude': link('Parse reply'),
    'Parse reply': link('Usable?'),
    'Usable?': {
      main: [
        [{ node: 'Record suggestion', type: 'main', index: 0 }],
        [{ node: 'Record failure', type: 'main', index: 0 }],
      ],
    },
    'Record suggestion': link('Record success'),
  };
  return { name: spec.name, nodes, connections, settings: settings() };
};

const wf05 = aiPoller({
  wf: '05',
  name: NAMES.wf05,
  minutes: 10,
  capability: 'DOC',
  workPath: '/ai/work/doc',
  promptVersion: 'doc-1',
  subjectType: 'attachment',
  subject: 'attachment_id',
  buildFile: 'ai-doc-build.js',
  fetchFile: true,
});
const wf06 = aiPoller({
  wf: '06',
  name: NAMES.wf06,
  minutes: 10,
  capability: 'REVIEW',
  workPath: '/ai/work/review',
  promptVersion: 'review-1',
  subjectType: 'purchase_request',
  subject: 'request_no',
  buildFile: 'ai-review-build.js',
  fetchFile: false,
});
const wf08 = aiPoller({
  wf: '08',
  name: NAMES.wf08,
  minutes: 360,
  capability: 'INSIGHT',
  workPath: '/ai/work/insight',
  promptVersion: 'insight-1',
  subjectType: 'report',
  subject: 'period',
  buildFile: 'ai-insight-build.js',
  fetchFile: false,
});

// WF-07 Procurement Assistant (AG3): the backend calls this webhook synchronously for one user's
// question; the backend reserves and records the run and builds the read-only context from that
// user's permissions. Nothing is stored here or there (ND-16).
const ASSIST_REPLY = [
  '// Reply to the backend: the answer and the token counts (the backend prices the run).',
  'const parsed = $input.first().json;',
  "if (!parsed.ok) throw new Error('No usable answer: ' + (parsed.error_code || 'empty'));",
  'return [{ json: { answer: parsed.text.slice(0, 4000), input_tokens: parsed.input_tokens, output_tokens: parsed.output_tokens } }];',
  '',
].join('\n');
const wf07 = (() => {
  const id = ids('07');
  return {
    name: NAMES.wf07,
    nodes: [
      {
        id: id(),
        name: 'Webhook',
        type: 'n8n-nodes-base.webhook',
        typeVersion: 2,
        position: [0, 300],
        webhookId: 'naqsh-assistant',
        parameters: {
          httpMethod: 'POST',
          path: 'naqsh-assistant',
          authentication: 'headerAuth',
          responseMode: 'lastNode',
          responseData: 'firstEntryJson',
          options: {},
        },
        credentials: cred(CREDENTIALS.webhookToken),
      },
      aiConfigNode(id, [200, 300], 'text'),
      codeNode(id, 'Build request', [400, 300], 'ai-assist-build.js'),
      callClaude(id, [600, 300], { continueOnError: false }),
      codeNode(id, 'Parse reply', [800, 300], 'ai-parse.js', 'runOnceForEachItem'),
      codeNodeInline(id, 'Reply', [1000, 300], ASSIST_REPLY),
    ],
    connections: {
      Webhook: link('Config'),
      Config: link('Build request'),
      'Build request': link('Call Claude'),
      'Call Claude': link('Parse reply'),
      'Parse reply': link('Reply'),
    },
    settings: settings(),
  };
})();

export const WORKFLOWS = {
  'wf-01-notification-dispatcher.json': wf01,
  'wf-02-periodic-reports.json': wf02,
  'wf-03-exceptions-monitor.json': wf03,
  'wf-04-error-handler.json': wf04,
  'wf-05-document-intelligence.json': wf05,
  'wf-06-compliance-review.json': wf06,
  'wf-07-procurement-assistant.json': wf07,
  'wf-08-insights.json': wf08,
};
