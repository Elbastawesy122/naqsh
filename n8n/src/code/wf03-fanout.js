// WF-03 "Fan out alerts" (n8n Code node, Run Once for All Items). Plain JS, no require().
// Input: GET /integrations/v1/exceptions ({ items: [...] }); the backend lists only alerts that are
// due now, with the recipients still to be told. Output: one item per (alert_key, recipient).
const body = $input.first().json;
if (!body || !Array.isArray(body.items)) throw new Error('Invalid /exceptions response');
const out = [];
for (const item of body.items) {
  for (const r of item.recipients || []) {
    out.push({ json: { alert_key: item.alert_key, recipient: r.user_id } });
  }
}
return out;
