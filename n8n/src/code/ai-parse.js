// AI workflows "Parse model reply" (n8n Code node, Run Once for Each Item). Plain JS, no require().
// Input: the Anthropic Messages API reply (or an HTTP error item, the node continues on error).
// Output: { ok, payload | text, input_tokens, output_tokens, error_code }.
// - stop_reason "refusal" or "max_tokens" → not ok (nothing is recorded as a suggestion);
// - the JSON answer is the `text` content block (structured output); thinking blocks are skipped;
// - usage comes from the reply so the backend can price the run (it never trusts a cost from here).
const reply = $input.item.json || {};
const usage = reply.usage || {};
const base = {
  input_tokens: Number(usage.input_tokens || 0),
  output_tokens: Number(usage.output_tokens || 0),
};
if (!Array.isArray(reply.content)) {
  return { json: { ...base, ok: false, error_code: 'provider_error' } };
}
if (reply.stop_reason === 'refusal') return { json: { ...base, ok: false, error_code: 'refusal' } };
if (reply.stop_reason === 'max_tokens')
  return { json: { ...base, ok: false, error_code: 'max_tokens' } };
const text = reply.content
  .filter((block) => block && block.type === 'text')
  .map((block) => block.text)
  .join('');
const mode = $('Config').first().json.parse_mode;
if (mode === 'text') return { json: { ...base, ok: text.trim() !== '', text } };
try {
  return { json: { ...base, ok: true, payload: JSON.parse(text) } };
} catch {
  return { json: { ...base, ok: false, error_code: 'invalid_json' } };
}
