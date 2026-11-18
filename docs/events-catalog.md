<!-- GENERATED from packages/contracts/src. Do not edit by hand: run `UPDATE_CATALOG_DOCS=1 pnpm --filter @naqsh/contracts test`. -->

# Events catalog

Source: `packages/contracts/src/events.ts` and `integration.ts` (F1). Spec §12.5–§12.7.

## Envelope

Every event is written to `outbox_events` in the same transaction as the business change, then sent to n8n WF-01 by the backend sender. Fields: `event_id`, `event_type`, `event_version`, `occurred_at`, `correlation_id`, `causation_id`, `priority` (urgent, normal, low), `expires_at`, `data_classification`, `recipients` (`user_id`, `name`, `email`, `role_in_event`), `links.primary`, `data`.

Rules: names are `<entity>.<past_action>`; adding an optional field keeps the version; any incompatible change raises `event_version`; n8n routes by type and version; recipients are decided by the backend only; messages carry no sensitive details.

## Events

| Event | Version | Producer | `data` fields |
| --- | --- | --- | --- |
| `request.submitted` | 1 | approvals (C1) | `request_no`, `title`, `project_name`, `total_amount`, `chain`, `priority` |
| `approval.step_assigned` | 1 | approvals (C1) | `request_no`, `title`, `total_amount`, `step_label`, `priority`, `acting_for` |
| `request.approved` | 1 | approvals (C1) | `request_no`, `title` |
| `request.rejected` | 1 | approvals (C1) | `request_no`, `title`, `step_label`, `reason` |
| `request.withdrawn` | 1 | approvals (C1) | `request_no`, `title`, `cancelled_after_approval`, `reason` |
| `request.cancelled` | 1 | approvals (C1) | `request_no`, `title`, `cancelled_after_approval`, `reason` |
| `request.resubmitted` | 1 | approvals (C1) | `request_no`, `cycle_no` |
| `request.blocked` | 1 | approvals (C1) | `request_no`, `block_reason` |
| `approval.reminder_due` | 1 | scheduler (N2) | `request_no`, `step_label`, `waiting_since`, `reminder_no` |
| `approval.step_escalated` | 1 | scheduler (N2) | `request_no`, `step_label`, `waiting_hours`, `escalation_level` |
| `delegation.activated` | 1 | delegations (C2) | `delegation_id`, `authority`, `starts_at`, `ends_at`, `ended_reason` |
| `delegation.expiring_soon` | 1 | scheduler (N2) | `delegation_id`, `authority`, `starts_at`, `ends_at`, `ended_reason` |
| `delegation.ended` | 1 | delegations (C2) / scheduler (N2) | `delegation_id`, `authority`, `starts_at`, `ends_at`, `ended_reason` |
| `supplier.pending_approval` | 1 | suppliers (A2) | `supplier_id`, `name` |
| `supplier.suspended` | 1 | suppliers (A2) | `supplier_id`, `name` |
| `review_flag.created` | 1 | requests (B1) | `flag_type`, `request_no`, `related_request_no` |
| `attachment.accepted` | 1 | attachments (B2) | `attachment_id`, `request_id`, `category` |
| `audit.daily_pin` | 1 | audit (D1) | `pin_date`, `last_seq`, `last_hash`, `chain_valid` |
| `integration.event_dead` | 1 | sender (N1) | `event_type`, `event_id`, `last_error` |
| `report.period_closed` | 1 | scheduler (N2) | `period`, `snapshot_id` |
| `ai.suggestion.ready` | 1 | ai-support (Release 2, AI1) | `request_no`, `suggestion_id`, `status` |

## Delivery and security

| Item | Value |
| --- | --- |
| Webhook signature | HMAC-SHA256 hex of `timestamp + "." + raw_body` in `x-naqsh-signature` as `sha256=<hex>`; timestamp in `x-naqsh-timestamp`; max skew 300 s |
| Fallback (T-08, ND-34) | Long secret header over the private network, and unknown `event_id` rejected at claim |
| Retry schedule (CFG-11) | 30 s, 120 s, 600 s, 1800 s, 3600 s, then every 10800 s, up to 86400 s; then DEAD and an in-app Admin notification |
| Deduplication | Deterministic `idempotency_key` (unique); WF-01 claims each (event, recipient, channel) delivery first |
| Integration scopes | `deliveries`, `reports:read`, `exceptions:read`, `failures:write`, `ai:runs`, `ai:suggestions` |
