// Source of the n8n workflow exports (N1+, §18.2). `node n8n/build.mjs` writes n8n/workflows/*.json;
// CI checks the committed files equal this output (`pnpm check:n8n-workflows`).
//
// Exports carry NO secrets and NO instance ids: credentials are referenced by name with the
// placeholder id `@credential:<name>`, and instance settings by `@config:<key>`. The deploy script
// (n8n/deploy.mjs) resolves both against the live instance and its environment.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const code = (name) => readFileSync(join(here, 'code', name), 'utf8');

export const CREDENTIALS = {
  webhookToken: 'Naqsh WF-01 Webhook Token',
  naqshApi: 'Naqsh Integration API',
  resend: 'Resend API',
};
const cred = (name) => ({ httpHeaderAuth: { id: `@credential:${name}`, name } });
const config = (key) => `@config:${key}`;

const API = "$('Config').first().json.naqsh_api_base";
const httpDefaults = { timeout: 10_000 };

const wf01 = {
  name: 'WF-01 Notification Dispatcher',
  nodes: [
    {
      id: 'b7d0b0a1-0001-4000-8000-000000000001',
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
    {
      id: 'b7d0b0a1-0002-4000-8000-000000000002',
      name: 'Config',
      type: 'n8n-nodes-base.set',
      typeVersion: 3.4,
      position: [220, 300],
      parameters: {
        mode: 'manual',
        includeOtherFields: false,
        assignments: {
          assignments: [
            { id: 'c1', name: 'naqsh_api_base', type: 'string', value: config('NAQSH_API_BASE') },
            { id: 'c2', name: 'mail_from', type: 'string', value: config('MAIL_FROM') },
          ],
        },
        options: {},
      },
    },
    {
      id: 'b7d0b0a1-0003-4000-8000-000000000003',
      name: 'Validate event',
      type: 'n8n-nodes-base.code',
      typeVersion: 2,
      position: [440, 300],
      parameters: {
        mode: 'runOnceForAllItems',
        jsCode: code('wf01-validate.js'),
      },
    },
    {
      id: 'b7d0b0a1-0004-4000-8000-000000000004',
      name: 'Needs email?',
      type: 'n8n-nodes-base.if',
      typeVersion: 2.2,
      position: [660, 300],
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
          conditions: [
            {
              id: 'i1',
              leftValue: '={{ $json.needs_email }}',
              rightValue: '',
              operator: { type: 'boolean', operation: 'true', singleValue: true },
            },
          ],
          combinator: 'and',
        },
        options: {},
      },
    },
    {
      id: 'b7d0b0a1-0005-4000-8000-000000000005',
      name: 'Claim delivery',
      type: 'n8n-nodes-base.httpRequest',
      typeVersion: 4.2,
      position: [880, 200],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 2000,
      parameters: {
        method: 'POST',
        url: `={{ ${API} }}/integrations/v1/deliveries/claim`,
        authentication: 'genericCredentialType',
        genericAuthType: 'httpHeaderAuth',
        sendBody: true,
        specifyBody: 'json',
        jsonBody:
          "={{ JSON.stringify({ event_id: $json.event_id, recipient: $json.recipient, channel: 'email' }) }}",
        options: httpDefaults,
      },
      credentials: cred(CREDENTIALS.naqshApi),
    },
    {
      id: 'b7d0b0a1-0006-4000-8000-000000000006',
      name: 'Claimed?',
      type: 'n8n-nodes-base.if',
      typeVersion: 2.2,
      position: [1100, 200],
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
          conditions: [
            {
              id: 'i2',
              leftValue: '={{ $json.status }}',
              rightValue: 'claimed',
              operator: { type: 'string', operation: 'equals' },
            },
          ],
          combinator: 'and',
        },
        options: {},
      },
    },
    {
      id: 'b7d0b0a1-0007-4000-8000-000000000007',
      name: 'Render email',
      type: 'n8n-nodes-base.code',
      typeVersion: 2,
      position: [1320, 100],
      parameters: { mode: 'runOnceForAllItems', jsCode: code('wf01-render.js') },
    },
    {
      id: 'b7d0b0a1-0008-4000-8000-000000000008',
      name: 'Send via Resend',
      type: 'n8n-nodes-base.httpRequest',
      typeVersion: 4.2,
      position: [1540, 100],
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
    {
      id: 'b7d0b0a1-0009-4000-8000-000000000009',
      name: 'Record sent',
      type: 'n8n-nodes-base.httpRequest',
      typeVersion: 4.2,
      position: [1760, 0],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 2000,
      parameters: {
        method: 'POST',
        url: `={{ ${API} }}/integrations/v1/deliveries/{{ $('Render email').item.json.delivery_id }}/result`,
        authentication: 'genericCredentialType',
        genericAuthType: 'httpHeaderAuth',
        sendBody: true,
        specifyBody: 'json',
        jsonBody:
          "={{ JSON.stringify({ status: 'sent', provider_message_id: String($json.id) }) }}",
        options: httpDefaults,
      },
      credentials: cred(CREDENTIALS.naqshApi),
    },
    {
      id: 'b7d0b0a1-0010-4000-8000-000000000010',
      name: 'Record failed',
      type: 'n8n-nodes-base.httpRequest',
      typeVersion: 4.2,
      position: [1760, 200],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 2000,
      parameters: {
        method: 'POST',
        url: `={{ ${API} }}/integrations/v1/deliveries/{{ $('Render email').item.json.delivery_id }}/result`,
        authentication: 'genericCredentialType',
        genericAuthType: 'httpHeaderAuth',
        sendBody: true,
        specifyBody: 'json',
        jsonBody:
          "={{ JSON.stringify({ status: 'failed', error: String(($json.error && $json.error.message) || 'Resend send failed').slice(0, 900) }) }}",
        options: httpDefaults,
      },
      credentials: cred(CREDENTIALS.naqshApi),
    },
    {
      id: 'b7d0b0a1-0011-4000-8000-000000000011',
      name: 'Fail execution',
      type: 'n8n-nodes-base.stopAndError',
      typeVersion: 1,
      position: [1980, 200],
      parameters: { errorMessage: 'Resend delivery failed; the backend will retry the event' },
    },
  ],
  connections: {
    Webhook: { main: [[{ node: 'Config', type: 'main', index: 0 }]] },
    Config: { main: [[{ node: 'Validate event', type: 'main', index: 0 }]] },
    'Validate event': { main: [[{ node: 'Needs email?', type: 'main', index: 0 }]] },
    'Needs email?': { main: [[{ node: 'Claim delivery', type: 'main', index: 0 }], []] },
    'Claim delivery': { main: [[{ node: 'Claimed?', type: 'main', index: 0 }]] },
    'Claimed?': { main: [[{ node: 'Render email', type: 'main', index: 0 }], []] },
    'Render email': { main: [[{ node: 'Send via Resend', type: 'main', index: 0 }]] },
    'Send via Resend': {
      main: [
        [{ node: 'Record sent', type: 'main', index: 0 }],
        [{ node: 'Record failed', type: 'main', index: 0 }],
      ],
    },
    'Record failed': { main: [[{ node: 'Fail execution', type: 'main', index: 0 }]] },
  },
  // §12.6 hardening: keep failed executions (pruned at 14 days by the instance), not successful ones.
  settings: {
    executionOrder: 'v1',
    saveDataSuccessExecution: 'none',
    saveDataErrorExecution: 'all',
    saveManualExecutions: false,
    callerPolicy: 'workflowsFromSameOwner',
  },
};

export const WORKFLOWS = { 'wf-01-notification-dispatcher.json': wf01 };
