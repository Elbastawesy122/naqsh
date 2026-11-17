// WF-01 "Validate event" (n8n Code node, Run Once for All Items). Plain JS, no require().
// Input: the webhook item. Output: one item per recipient for email events, or a single
// `needs_email: false` item for events WF-01 acknowledges without email. Anything else throws, so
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
]);
// Consumed elsewhere: AI (AI1+), WF-03 via /exceptions (N2), WF-02 schedule (N2).
const ACK_ONLY_EVENTS = new Set(['attachment.accepted', 'audit.daily_pin', 'report.period_closed']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const item = $('Webhook').first();
const body = (item && item.json && item.json.body) || {};
if (!UUID.test(String(body.event_id))) throw new Error('Invalid envelope: event_id');
if (typeof body.event_type !== 'string') throw new Error('Invalid envelope: event_type');
if (body.event_version !== 1) {
  throw new Error(`Unsupported event_version ${String(body.event_version)} for ${body.event_type}`);
}
if (ACK_ONLY_EVENTS.has(body.event_type)) {
  return [{ json: { needs_email: false, event_id: body.event_id, event_type: body.event_type } }];
}
if (!EMAIL_EVENTS.has(body.event_type)) throw new Error(`Unknown event_type ${body.event_type}`);
if (!Array.isArray(body.recipients) || body.recipients.length === 0) {
  throw new Error('Invalid envelope: recipients');
}
const seen = new Set();
const out = [];
for (const recipient of body.recipients) {
  const id = recipient && recipient.user_id;
  if (!UUID.test(String(id))) throw new Error('Invalid envelope: recipient user_id');
  if (seen.has(id)) continue;
  seen.add(id);
  out.push({ json: { needs_email: true, event_id: body.event_id, recipient: id } });
}
return out;
