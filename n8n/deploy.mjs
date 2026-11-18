// Deploys the Naqsh workflows to the owner's n8n through its public API (N1/N2, §18.2 "import the
// workflows from the repository"). Never prints a secret value.
//
//   node n8n/deploy.mjs                 create/update credentials and workflows (inactive)
//   node n8n/deploy.mjs --activate      … and activate them
//   node n8n/deploy.mjs --status        list the Naqsh workflows and their state
//   node n8n/deploy.mjs --ai [--activate]  ONLY the AI workflows WF-05..08 and the Anthropic
//                                          credential (from ANTHROPIC_API_KEY); WF-01..04 untouched
//
// Reads D:/naqsh/.env (or the process env):
//   N8N_BASE_URL (default the owner's instance), N8N_API_KEY,
//   NAQSH_API_ORIGIN, NAQSH_N8N_WEBHOOK_TOKEN, NAQSH_N8N_INTEGRATION_KEY, RESEND_API_KEY,
//   NAQSH_MAIL_FROM (default "Naqsh <onboarding@resend.dev>" until EX-08),
//   NAQSH_MAIL_ALLOWLIST (default: FIRST_ADMIN_DELIVER_TO + delivered@resend.dev; "*" after EX-08).
//
// Safety: only workflows whose name starts with "Naqsh WF-" are created or updated; credentials are
// created only when missing (an existing one is reused, never overwritten, unless --rotate-credentials).
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CREDENTIALS, NAMES, WORKFLOWS } from './src/workflows.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
const env = process.env;
const args = new Set(process.argv.slice(2));
const BASE = (env.N8N_BASE_URL ?? 'https://primary-production-7a6f4.up.railway.app').replace(
  /\/$/,
  '',
);

const need = (name) => {
  const value = env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
const api = async (method, path, body) => {
  const r = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: {
      'X-N8N-API-KEY': need('N8N_API_KEY'),
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  const json = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status} ${json?.message ?? ''}`.trim());
  return json;
};
const all = async (path) => {
  const items = [];
  let cursor;
  do {
    const page = await api(
      'GET',
      `${path}${path.includes('?') ? '&' : '?'}limit=250${cursor ? `&cursor=${cursor}` : ''}`,
    );
    items.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
};

const naqshWorkflows = async () =>
  (await all('/workflows')).filter((w) => w.name.startsWith('Naqsh WF-') && !w.isArchived);

if (args.has('--status')) {
  for (const w of await naqshWorkflows())
    console.log(`${w.active ? 'ACTIVE  ' : 'inactive'} ${w.id}  ${w.name}`);
  process.exit(0);
}

// 1. Credentials (Header Auth), by name.
const AI_ONLY = args.has('--ai');
const credentialSpecs = [
  [CREDENTIALS.webhookToken, 'x-naqsh-webhook-token', need('NAQSH_N8N_WEBHOOK_TOKEN')],
  [CREDENTIALS.naqshApi, 'Authorization', `Bearer ${need('NAQSH_N8N_INTEGRATION_KEY')}`],
  [CREDENTIALS.resend, 'Authorization', `Bearer ${need('RESEND_API_KEY')}`],
  // EX-13 (approved 2026-11-18): the provider key lives in n8n only.
  ...(AI_ONLY ? [[CREDENTIALS.anthropic, 'x-api-key', need('ANTHROPIC_API_KEY')]] : []),
];
const existingCreds = await all('/credentials');
const credentialIds = {};
for (const [name, header, value] of credentialSpecs) {
  const found = existingCreds.find((c) => c.name === name && c.type === 'httpHeaderAuth');
  if (found && !args.has('--rotate-credentials')) {
    credentialIds[name] = found.id;
    console.log(`credential ${name}: exists (${found.id})`);
    continue;
  }
  if (found) await api('DELETE', `/credentials/${found.id}`);
  const created = await api('POST', '/credentials', {
    name,
    type: 'httpHeaderAuth',
    data: { name: header, value },
  });
  credentialIds[name] = created.id;
  console.log(`credential ${name}: ${found ? 'rotated' : 'created'} (${created.id})`);
}

// 2. Workflows, dependencies first.
const config = {
  NAQSH_API_BASE: need('NAQSH_API_ORIGIN').replace(/\/$/, ''),
  MAIL_FROM: env.NAQSH_MAIL_FROM ?? 'Naqsh <onboarding@resend.dev>',
  // EX-08 pending: only the Resend owner inbox and Resend's sink address; '*' after EX-08.
  MAIL_ALLOWLIST:
    env.NAQSH_MAIL_ALLOWLIST ??
    [env.FIRST_ADMIN_DELIVER_TO, 'delivered@resend.dev'].filter(Boolean).join(','),
};
const workflowIds = Object.fromEntries((await naqshWorkflows()).map((w) => [w.name, w.id]));
const resolve = (value) => {
  if (typeof value === 'string') {
    return value
      .replace(
        /^@credential:(.+)$/,
        (_, n) =>
          credentialIds[n] ??
          (() => {
            throw new Error(`No credential ${n}`);
          })(),
      )
      .replace(
        /^@config:(.+)$/,
        (_, k) =>
          config[k] ??
          (() => {
            throw new Error(`No config ${k}`);
          })(),
      )
      .replace(
        /^@workflow:(.+)$/,
        (_, n) =>
          workflowIds[n] ??
          (() => {
            throw new Error(`Workflow ${n} not deployed yet`);
          })(),
      );
  }
  if (Array.isArray(value)) return value.map(resolve);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v)]));
  return value;
};
const order = AI_ONLY
  ? [NAMES.wf05, NAMES.wf06, NAMES.wf07, NAMES.wf08]
  : [NAMES.wf04, NAMES.wf02, NAMES.wf03, NAMES.wf01];
const byName = Object.fromEntries(Object.values(WORKFLOWS).map((w) => [w.name, w]));
for (const name of order) {
  const source = byName[name];
  const body = resolve({
    name: source.name,
    nodes: source.nodes,
    connections: source.connections,
    settings: source.settings,
  });
  if (workflowIds[name]) {
    await api('PUT', `/workflows/${workflowIds[name]}`, body);
    console.log(`workflow ${name}: updated (${workflowIds[name]})`);
  } else {
    const created = await api('POST', '/workflows', body);
    workflowIds[name] = created.id;
    console.log(`workflow ${name}: created (${created.id})`);
  }
}

// 3. Activation (WF-02 and WF-04 are called by other workflows; n8n activates triggers only for
// WF-01 (webhook) and WF-03 (schedule), but activating all keeps the state explicit).
if (args.has('--activate')) {
  for (const name of order) {
    try {
      await api('POST', `/workflows/${workflowIds[name]}/activate`);
      console.log(`workflow ${name}: activated`);
    } catch (error) {
      // WF-02 (Execute Workflow Trigger) and WF-04 (Error Trigger) run when called; n8n may refuse
      // to "activate" a workflow without an activatable trigger. That is not a failure.
      if ([NAMES.wf02, NAMES.wf04].includes(name)) {
        console.log(`workflow ${name}: runs on call (${error.message})`);
      } else throw error;
    }
  }
}
for (const w of await naqshWorkflows())
  console.log(`${w.active ? 'ACTIVE  ' : 'inactive'} ${w.id}  ${w.name}`);
