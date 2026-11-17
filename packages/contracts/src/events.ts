// Event catalog (owned by F1). Spec §12.5 (envelope and events), §12.7 (outbox).
// Rules: names are `<entity>.<past_action>`; an optional field never changes the version; any
// incompatible change raises event_version; n8n routes by type and version; recipients are always
// decided by the backend; messages carry no sensitive details (they are seen after login).
// Event payloads use snake_case, exactly as the envelope in §12.5.
import { z } from 'zod';

import { IsoDateTime, Money, RequestNo, Uuid } from './common.js';
import { Authority, BlockedReason, Priority } from './enums.js';

export const Recipient = z.strictObject({
  user_id: Uuid,
  name: z.string().min(1),
  email: z.email(),
  role_in_event: z.string().min(1).max(50),
});

const RequestRefData = { request_no: RequestNo, title: z.string() };
const StepLabel = z.string().min(1).max(100);

export const EVENTS = {
  'request.submitted': {
    version: 1,
    producer: 'approvals (C1)',
    data: z.strictObject({
      ...RequestRefData,
      project_name: z.string(),
      total_amount: Money,
      chain: z.array(Authority).min(1),
      priority: Priority,
    }),
  },
  'approval.step_assigned': {
    version: 1,
    producer: 'approvals (C1)',
    data: z.strictObject({
      ...RequestRefData,
      total_amount: Money,
      step_label: StepLabel,
      priority: Priority,
      acting_for: Uuid.nullable(),
    }),
  },
  'request.approved': {
    version: 1,
    producer: 'approvals (C1)',
    data: z.strictObject(RequestRefData),
  },
  'request.rejected': {
    version: 1,
    producer: 'approvals (C1)',
    data: z.strictObject({ ...RequestRefData, step_label: StepLabel, reason: z.string().min(1) }),
  },
  'request.withdrawn': {
    version: 1,
    producer: 'approvals (C1)',
    data: z.strictObject({
      ...RequestRefData,
      cancelled_after_approval: z.literal(false),
      reason: z.string().nullable(),
    }),
  },
  'request.cancelled': {
    version: 1,
    producer: 'approvals (C1)',
    data: z.strictObject({
      ...RequestRefData,
      cancelled_after_approval: z.boolean(),
      reason: z.string().min(1),
    }),
  },
  'request.resubmitted': {
    version: 1,
    producer: 'approvals (C1)',
    data: z.strictObject({ request_no: RequestNo, cycle_no: z.number().int().min(2) }),
  },
  'request.blocked': {
    version: 1,
    producer: 'approvals (C1)',
    data: z.strictObject({ request_no: RequestNo, block_reason: BlockedReason }),
  },
  'approval.reminder_due': {
    version: 1,
    producer: 'scheduler (N2)',
    data: z.strictObject({
      request_no: RequestNo,
      step_label: StepLabel,
      waiting_since: IsoDateTime,
      reminder_no: z.number().int().min(1),
    }),
  },
  'approval.step_escalated': {
    version: 1,
    producer: 'scheduler (N2)',
    data: z.strictObject({
      request_no: RequestNo,
      step_label: StepLabel,
      waiting_hours: z.number().min(0),
      escalation_level: z.number().int().min(1),
    }),
  },
  'delegation.activated': {
    version: 1,
    producer: 'delegations (C2)',
    data: z.strictObject({
      delegation_id: Uuid,
      authority: Authority,
      starts_at: IsoDateTime,
      ends_at: IsoDateTime,
      ended_reason: z.null(),
    }),
  },
  'delegation.expiring_soon': {
    version: 1,
    producer: 'scheduler (N2)',
    data: z.strictObject({
      delegation_id: Uuid,
      authority: Authority,
      starts_at: IsoDateTime,
      ends_at: IsoDateTime,
      ended_reason: z.null(),
    }),
  },
  'delegation.ended': {
    version: 1,
    producer: 'delegations (C2) / scheduler (N2)',
    data: z.strictObject({
      delegation_id: Uuid,
      authority: Authority,
      starts_at: IsoDateTime,
      ends_at: IsoDateTime,
      ended_reason: z.enum(['EXPIRED', 'ENDED_EARLY']),
    }),
  },
  'supplier.pending_approval': {
    version: 1,
    producer: 'suppliers (A2)',
    data: z.strictObject({ supplier_id: Uuid, name: z.string() }),
  },
  'supplier.suspended': {
    version: 1,
    producer: 'suppliers (A2)',
    data: z.strictObject({ supplier_id: Uuid, name: z.string() }),
  },
  'review_flag.created': {
    version: 1,
    producer: 'requests (B1)',
    data: z.strictObject({
      flag_type: z.enum(['POSSIBLE_SPLIT', 'POSSIBLE_DUPLICATE', 'POSSIBLE_RELATED']),
      request_no: RequestNo,
      related_request_no: RequestNo,
    }),
  },
  'attachment.accepted': {
    version: 1,
    producer: 'attachments (B2)',
    /** No content and no file name (§12.5). Consumed later by AI capabilities. */
    data: z.strictObject({
      attachment_id: Uuid,
      request_id: Uuid,
      category: z.enum(['QUOTATION', 'EXCEPTION_SUPPORT', 'SUPPORTING']),
    }),
  },
  'audit.daily_pin': {
    version: 1,
    producer: 'audit (D1)',
    /**
     * Daily anchor of the audit chain (§11.3 layer 4): WF-03 emails the last hash to the Auditor
     * and Senior Management, so a full rewrite of the chain becomes visible. No entry content.
     */
    data: z.strictObject({
      pin_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      last_seq: z.string().regex(/^\d+$/),
      last_hash: z.string().regex(/^[0-9a-f]{64}$/),
      chain_valid: z.boolean(),
    }),
  },
  'integration.event_dead': {
    version: 1,
    producer: 'sender (N1)',
    data: z.strictObject({
      event_type: z.string(),
      event_id: Uuid,
      last_error: z.string().max(1000),
    }),
  },
  'report.period_closed': {
    version: 1,
    producer: 'scheduler (N2)',
    data: z.strictObject({
      period: z.string().regex(/^(weekly-\d{4}-W\d{2}|monthly-\d{4}-\d{2})$/),
      snapshot_id: z.string().min(1),
    }),
  },
  'ai.suggestion.ready': {
    version: 1,
    producer: 'ai-support (Release 2, AI1)',
    data: z.strictObject({
      request_no: RequestNo,
      suggestion_id: Uuid,
      status: z.string().min(1),
    }),
  },
} as const;

export type EventType = keyof typeof EVENTS;
export const EVENT_TYPES = Object.keys(EVENTS) as EventType[];
export const EventType = z.enum(EVENT_TYPES as [EventType, ...EventType[]]);

/** Unified envelope (§12.5). `data` is validated per event type by `parseEvent`. */
export const EventEnvelope = z.strictObject({
  event_id: Uuid,
  event_type: EventType,
  event_version: z.number().int().min(1),
  occurred_at: IsoDateTime,
  correlation_id: z.string().min(1).max(100),
  causation_id: z.string().min(1).max(100).nullable(),
  priority: z.enum(['urgent', 'normal', 'low']),
  expires_at: IsoDateTime.nullable(),
  data_classification: z.enum(['internal', 'confidential']),
  recipients: z.array(Recipient),
  links: z.strictObject({ primary: z.url() }).catchall(z.url()),
  data: z.record(z.string(), z.unknown()),
});
export type EventEnvelope = z.infer<typeof EventEnvelope>;

/** Validates the envelope, then the data against the schema of its type and version. */
export const parseEvent = (input: unknown) => {
  const envelope = EventEnvelope.parse(input);
  const definition = EVENTS[envelope.event_type];
  if (envelope.event_version !== definition.version) {
    throw new Error(
      `Unsupported version ${String(envelope.event_version)} for ${envelope.event_type}`,
    );
  }
  return { ...envelope, data: definition.data.parse(envelope.data) as Record<string, unknown> };
};
