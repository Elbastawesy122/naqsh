// WF-01 "Validate event" (n8n Code node, Run Once for All Items). Plain JS, no require().
// Input: the webhook item. Output items carry `kind`:
//   'email'  one item per recipient (WF-01 claims, renders and sends);
//   'report' one item per recipient of report.period_closed (handed to WF-02, N2);
//   'ack'    a single item for events consumed elsewhere (acknowledged without email). Anything else throws, so
// the execution fails, the webhook answers 500 and the backend retries / marks DEAD (§12.7).
// Addresses and content are NOT taken from here: the claim response is authoritative (ADR-N1-01).
const EMAIL_EVENTS = new Set([
  'request.submitted',
  'approval.step_assigned',
  'request.approved',
  'request.rejected',
  'request.withdrawn',
  'request.cancelled',
  'request.resubmitted',
  'request.blocked',
  'approval.reminder_due',
  'approval.step_escalated',
  'delegation.activated',
  'delegation.expiring_soon',
  'delegation.ended',
  'supplier.pending_approval',
  'supplier.suspended',
  'review_flag.created',
  'integration.event_dead',
  // D1 daily pin of the audit chain (§11.3): recipients chosen by the backend (Auditor, SM).
  'audit.daily_pin',
]);
const REPORT_EVENTS = new Set(['report.period_closed']);
// Consumed elsewhere: AI capabilities (AI1+).
const ACK_ONLY_EVENTS = new Set(['attachment.accepted']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const item = $('Webhook').first();
const body = (item && item.json && item.json.body) || {};
if (!UUID.test(String(body.event_id))) throw new Error('Invalid envelope: event_id');
if (typeof body.event_type !== 'string') throw new Error('Invalid envelope: event_type');
if (body.event_version !== 1) {
  throw new Error(`Unsupported event_version ${String(body.event_version)} for ${body.event_type}`);
}
if (ACK_ONLY_EVENTS.has(body.event_type)) {
  return [{ json: { kind: 'ack', event_id: body.event_id, event_type: body.event_type } }];
}
const kind = REPORT_EVENTS.has(body.event_type) ? 'report' : 'email';
if (kind === 'email' && !EMAIL_EVENTS.has(body.event_type)) {
  throw new Error(`Unknown event_type ${body.event_type}`);
}
if (!Array.isArray(body.recipients)) throw new Error('Invalid envelope: recipients');
// A known event with nobody to tell is valid: the backend chose the recipients (§12.5) and found no
// active holder of the role (e.g. no Auditor yet for audit.daily_pin). Acknowledge it so the event
// completes as DISPATCHED instead of failing, retrying for 24 h and going DEAD.
if (body.recipients.length === 0) {
  return [
    {
      json: {
        kind: 'ack',
        event_id: body.event_id,
        event_type: body.event_type,
        reason: 'no_recipients',
      },
    },
  ];
}
const seen = new Set();
const out = [];
for (const recipient of body.recipients) {
  const id = recipient && recipient.user_id;
  if (!UUID.test(String(id))) throw new Error('Invalid envelope: recipient user_id');
  if (seen.has(id)) continue;
  seen.add(id);
  out.push({ json: { kind, event_id: body.event_id, recipient: id } });
}
return out;
