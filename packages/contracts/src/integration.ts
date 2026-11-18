// Integration contracts between the backend and n8n (owned by F1). Spec §12.1, §12.6, §12.7.
// n8n never reaches the database; it only calls /integrations/v1 on the private network with a
// scoped service key. No integration endpoint changes business data (§12.6, D-47).
import { z } from 'zod';

import { IsoDateTime, Uuid } from './common.js';

/** Scopes of integration_clients (§12.6). `ai:*` (AI1) record runs and suggestions only. */
export const INTEGRATION_SCOPES = [
  'deliveries',
  'reports:read',
  'exceptions:read',
  'failures:write',
  'ai:runs',
  'ai:suggestions',
] as const;
export const IntegrationScope = z.enum(INTEGRATION_SCOPES);
export type IntegrationScope = z.infer<typeof IntegrationScope>;

/**
 * Backend -> n8n webhook signing (§12.6): HMAC-SHA256 over `${timestamp}.${rawBody}`, hex encoded,
 * sent as `sha256=<hex>`. Requests whose timestamp differs from now by more than 5 minutes are
 * rejected. Fallback if raw-body HMAC is impossible in n8n (T-08, ND-34): a long secret in a
 * header over the private network, plus rejecting any event_id the claim step doesn't know.
 */
export const WEBHOOK_SIGNATURE = {
  timestampHeader: 'x-naqsh-timestamp',
  signatureHeader: 'x-naqsh-signature',
  eventIdHeader: 'x-naqsh-event-id',
  algorithm: 'sha256',
  signedPayload: (timestamp: string, rawBody: string) => `${timestamp}.${rawBody}`,
  maxSkewSeconds: 300,
} as const;

/** Outbox retry schedule (§12.7, CFG-11 default): seconds after each failed attempt, max age 24 h. */
export const OUTBOX_RETRY_SECONDS = [30, 120, 600, 1800, 3600] as const;
export const OUTBOX_RETRY_STEADY_SECONDS = 3 * 3600;
export const OUTBOX_MAX_AGE_SECONDS = 24 * 3600;

// POST /integrations/v1/deliveries/claim (scope: deliveries)
/** Event delivery (WF-01, WF-02): one outbox event to one of its recipients. */
export const ClaimEventDeliveryRequest = z.strictObject({
  event_id: Uuid,
  recipient: Uuid,
  channel: z.literal('email'),
});
/**
 * Alert delivery (WF-03, N2): one due alert from GET /exceptions to one of its recipients. The
 * backend re-derives the due alerts and refuses a key or recipient it did not list (§12.7 "period
 * or exception key with the same claim").
 */
export const ClaimAlertDeliveryRequest = z.strictObject({
  alert_key: z.string().regex(/^alert:[a-z_]+(:[A-Za-z0-9_-]+)?:\d+$/),
  recipient: Uuid,
  channel: z.literal('email'),
});
export const ClaimDeliveryRequest = z.union([ClaimEventDeliveryRequest, ClaimAlertDeliveryRequest]);
/**
 * N1 (ADR-N1-01): a successful claim returns the authoritative recipient and event content from
 * the outbox, and WF-01 renders and addresses the message from this response only, never from the
 * webhook body. A forged or replayed webhook therefore can't change who receives what.
 */
export const ClaimedEvent = z.strictObject({
  event_id: Uuid,
  event_type: z.string(),
  event_version: z.number().int().min(1),
  priority: z.enum(['urgent', 'normal', 'low']),
  links: z.record(z.string(), z.string()),
  data: z.record(z.string(), z.unknown()),
});
export const ClaimDeliveryResponse = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('claimed'),
    delivery_id: Uuid,
    recipient: z.strictObject({ name: z.string(), email: z.string() }),
    /** Present for an event claim. */
    event: ClaimedEvent.optional(),
    /** Present for an alert claim (N2). */
    alert: z
      .strictObject({ alert_key: z.string(), type: z.string(), summary: z.string() })
      .optional(),
  }),
  z.strictObject({ status: z.literal('already_sent') }),
]);

/**
 * Header WF-01's webhook checks with an n8n Header Auth credential (ND-34 path of T-08, ADR-N1-01).
 * Sent next to the HMAC signature, which stays the spec's primary control.
 */
export const WEBHOOK_TOKEN_HEADER = 'x-naqsh-webhook-token';

/** Service keys issued to n8n: `nqk_` + 43 base64url characters (32 random bytes). */
export const INTEGRATION_KEY_PATTERN = /^nqk_[A-Za-z0-9_-]{43}$/;

// POST /integrations/v1/deliveries/{deliveryId}/result (scope: deliveries)
export const DeliveryResultRequest = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('sent'), provider_message_id: z.string().min(1).max(200) }),
  z.strictObject({ status: z.literal('failed'), error: z.string().min(1).max(1000) }),
]);

// GET /integrations/v1/reports/{period} (scope: reports:read). Aggregates only (§12.4).
export const ReportPeriod = z.string().regex(/^(weekly-\d{4}-W\d{2}|monthly-\d{4}-\d{2})$/);
export const PeriodReportResponse = z.strictObject({
  period: ReportPeriod,
  generated_at: IsoDateTime,
  by_status: z.array(
    z.strictObject({
      status: z.string(),
      count: z.number().int().min(0),
      total_amount: z.string(),
    }),
  ),
  by_project: z.array(
    z.strictObject({
      project_code: z.string(),
      count: z.number().int().min(0),
      total_amount: z.string(),
    }),
  ),
  average_approval_hours: z.number().min(0).nullable(),
  overdue_steps: z.number().int().min(0),
  budget_exceeded_count: z.number().int().min(0),
  quote_exception_count: z.number().int().min(0),
});

// GET /integrations/v1/exceptions (scope: exceptions:read), polled by WF-03 (§12.2).
export const ExceptionItem = z.strictObject({
  exception_key: z.string().min(1).max(200),
  type: z.enum([
    'OUTBOX_DEAD',
    'OUTBOX_BACKLOG',
    'BACKUP_FAILED',
    'REVIEW_FLAG_OPEN',
    'AUDIT_HASH_PIN',
    'WORKFLOW_FAILED',
  ]),
  audience: z.enum(['ADMIN', 'FINANCE_MANAGER', 'AUDIT_PIN']),
  summary: z.string().max(500),
  first_seen_at: IsoDateTime,
  data: z.record(z.string(), z.unknown()).optional(),
  /**
   * N2: the alert that is due now, `alert:<exception_key>:<n>` where n counts CFG-15 re-alert
   * intervals since first_seen_at, and the recipients still to be told (decided by the backend).
   */
  alert_key: z.string(),
  recipients: z.array(z.strictObject({ user_id: Uuid, name: z.string(), email: z.string() })),
});
export const ExceptionsResponse = z.strictObject({ items: z.array(ExceptionItem) });

// POST /integrations/v1/failures (scope: failures:write), sent by WF-04.
export const WorkflowFailureRequest = z.strictObject({
  workflow_name: z.string().min(1).max(100),
  execution_id: z.string().min(1).max(100),
  failed_node: z.string().max(200).nullable(),
  error_message: z.string().min(1).max(2000),
  occurred_at: IsoDateTime,
});
export const WorkflowFailureResponse = z.strictObject({
  status: z.enum(['recorded', 'duplicate']),
});
