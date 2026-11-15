// Renders docs/api-catalog.md and docs/events-catalog.md from the code catalogs (owned by F1).
// The code is the source of truth; a test fails when the committed docs are out of date.
// Regenerate with: UPDATE_CATALOG_DOCS=1 pnpm --filter @naqsh/contracts test
import type { z } from 'zod';

import { API_CATALOG, type Access, requiresStepUp } from './api-catalog.js';
import { ENUMS } from './enums.js';
import { EVENTS, EVENT_TYPES } from './events.js';
import {
  INTEGRATION_SCOPES,
  OUTBOX_MAX_AGE_SECONDS,
  OUTBOX_RETRY_SECONDS,
  OUTBOX_RETRY_STEADY_SECONDS,
  WEBHOOK_SIGNATURE,
} from './integration.js';
import {
  ATTACHMENT_VISIBILITY,
  PERMISSIONS,
  PERMISSION_NAMES,
  type Permission,
} from './permissions.js';

const GENERATED =
  '<!-- GENERATED from packages/contracts/src. Do not edit by hand: run `UPDATE_CATALOG_DOCS=1 pnpm --filter @naqsh/contracts test`. -->';

const row = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
const header = (cells: readonly string[]) => [row(cells), row(cells.map(() => '---'))].join('\n');
const code = (value: string) => `\`${value}\``;

const accessLabel = (access: Access): string => {
  switch (access.kind) {
    case 'public':
      return 'public';
    case 'pre_mfa':
      return 'password step done, MFA pending';
    case 'session':
      return 'any signed-in user';
    case 'permission':
      return code(access.permission);
    case 'step_authority':
      return 'step authority (principal or valid delegate)';
    case 'integration':
      return `n8n key, scope ${code(access.scope)}`;
  }
};

const isStepUp = (permission: Permission) => PERMISSIONS[permission].stepUp;

export const renderApiCatalog = (): string => {
  const lines: string[] = [
    GENERATED,
    '',
    '# API catalog',
    '',
    'Source: `packages/contracts/src/api-catalog.ts` and `permissions.ts` (F1). Spec §8, §12.6, §14.3, §16, §23.3.',
    '',
    'Every endpoint has an owner phase and an access rule. Permission checks are layer 2 of §8.1; project scope, record state and rules such as "not the requester" are enforced by the owning module (layers 3 and 4). Hiding a button is never a control (§17).',
    '',
    '## Access rules',
    '',
    header(['Rule', 'Meaning']),
    row(['public', 'No session. Rate-limited; uniform responses where §14.2 requires them']),
    row([
      'password step done, MFA pending',
      'Only the MFA endpoints work before MFA completes (§14.2)',
    ]),
    row([
      'any signed-in user',
      'Full session with MFA; the module still applies scope and visibility',
    ]),
    row(['`permission`', 'The caller holds a role granting it (see the permission catalog)']),
    row([
      'step authority',
      'Principal or valid delegate for that step at decision time (§7.3, §7.4); never the requester; always step-up',
    ]),
    row([
      'n8n key, scope',
      'Integration service key with that scope, private network only (§12.6)',
    ]),
    '',
    '## Endpoints',
    '',
    header([
      'Method',
      'Path',
      'Owner',
      'Module',
      'Access',
      'Step-up',
      'Request',
      'Response',
      'Summary',
    ]),
    ...API_CATALOG.map((e) =>
      row([
        e.method,
        code(e.path),
        e.owner,
        e.module,
        accessLabel(e.access),
        requiresStepUp(e, isStepUp) ? 'yes' : '',
        e.request ? code(e.request) + (e.multipart ? ' (multipart)' : '') : '',
        e.response ? code(e.response) : '',
        e.summary,
      ]),
    ),
    '',
    `Total: ${String(API_CATALOG.length)} endpoints. AI endpoints are added in AI1.`,
    '',
    '## Permission catalog (eight roles, §4.2, §8.2)',
    '',
    `Roles: ${ENUMS.Role.map(code).join(', ')}. Scopes: own, project, all, operational (Admin, without financial attachments). Admin holds no financial permission (§4.4).`,
    '',
    header(['Permission', 'Roles (scope)', 'Step-up', 'Financial', 'Spec', 'Condition']),
    ...PERMISSION_NAMES.map((name) => {
      const def = PERMISSIONS[name];
      const grants = Object.entries(def.grants)
        .map(([role, scope]) => `${role} (${scope})`)
        .join(', ');
      const condition = 'condition' in def ? def.condition : '';
      return row([
        code(name),
        grants,
        def.stepUp ? 'yes' : '',
        def.financial ? 'yes' : '',
        def.spec,
        condition,
      ]);
    }),
    '',
    '## Attachment visibility (§8.3)',
    '',
    'Delegation documents are visible only to the delegator, the delegate, SENIOR_MANAGEMENT and AUDITOR.',
    '',
    header(['Role', 'Before submission', 'During approval', 'After closing']),
    ...Object.entries(ATTACHMENT_VISIBILITY).map(([role, v]) =>
      row([role, String(v.before_submit), String(v.during_approval), String(v.after_close)]),
    ),
    '',
  ];
  return lines.join('\n');
};

const fieldsOf = (schema: z.ZodObject) => Object.keys(schema.shape).map(code).join(', ');

export const renderEventsCatalog = (): string => {
  const lines: string[] = [
    GENERATED,
    '',
    '# Events catalog',
    '',
    'Source: `packages/contracts/src/events.ts` and `integration.ts` (F1). Spec §12.5–§12.7.',
    '',
    '## Envelope',
    '',
    'Every event is written to `outbox_events` in the same transaction as the business change, then sent to n8n WF-01 by the backend sender. Fields: `event_id`, `event_type`, `event_version`, `occurred_at`, `correlation_id`, `causation_id`, `priority` (urgent, normal, low), `expires_at`, `data_classification`, `recipients` (`user_id`, `name`, `email`, `role_in_event`), `links.primary`, `data`.',
    '',
    'Rules: names are `<entity>.<past_action>`; adding an optional field keeps the version; any incompatible change raises `event_version`; n8n routes by type and version; recipients are decided by the backend only; messages carry no sensitive details.',
    '',
    '## Events',
    '',
    header(['Event', 'Version', 'Producer', '`data` fields']),
    ...EVENT_TYPES.map((type) => {
      const def = EVENTS[type];
      return row([code(type), String(def.version), def.producer, fieldsOf(def.data)]);
    }),
    '',
    '## Delivery and security',
    '',
    header(['Item', 'Value']),
    row([
      'Webhook signature',
      `HMAC-SHA256 hex of ${code('timestamp + "." + raw_body')} in ${code(WEBHOOK_SIGNATURE.signatureHeader)} as ${code('sha256=<hex>')}; timestamp in ${code(WEBHOOK_SIGNATURE.timestampHeader)}; max skew ${String(WEBHOOK_SIGNATURE.maxSkewSeconds)} s`,
    ]),
    row([
      'Fallback (T-08, ND-34)',
      'Long secret header over the private network, and unknown `event_id` rejected at claim',
    ]),
    row([
      'Retry schedule (CFG-11)',
      `${OUTBOX_RETRY_SECONDS.map((s) => `${String(s)} s`).join(', ')}, then every ${String(OUTBOX_RETRY_STEADY_SECONDS)} s, up to ${String(OUTBOX_MAX_AGE_SECONDS)} s; then DEAD and an in-app Admin notification`,
    ]),
    row([
      'Deduplication',
      'Deterministic `idempotency_key` (unique); WF-01 claims each (event, recipient, channel) delivery first',
    ]),
    row(['Integration scopes', INTEGRATION_SCOPES.map(code).join(', ')]),
    '',
  ];
  return lines.join('\n');
};
