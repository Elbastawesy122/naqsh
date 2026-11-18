// WF-06 "Build review request" (n8n Code node, Run Once for Each Item). Plain JS, no require().
// Input: one work item { request_no, cycle_id, context } from the backend (business data only).
// AG-REVIEW gives neutral notes to the approvers. It never recommends approving or rejecting, and
// it doesn't redo the backend's split/duplicate scoring (§13.3): it explains and compares.
const str = { type: 'string' };
const schema = {
  type: 'object',
  properties: {
    summary: str,
    notes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['ITEM_DESCRIPTION', 'PRICE', 'QUOTATION', 'BUDGET', 'SUPPLIER', 'OTHER'],
          },
          severity: { type: 'string', enum: ['INFO', 'ATTENTION'] },
          text: str,
          reference: str,
        },
        required: ['kind', 'severity', 'text', 'reference'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'notes'],
  additionalProperties: false,
};
return {
  json: {
    anthropic_body: {
      model: 'claude-haiku-5-5',
      max_tokens: 3000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      system:
        'You review a submitted purchase request for its approvers in a Saudi company. Write in Arabic. ' +
        'Compare the item descriptions, quantities and prices with the extracted quotation data, and explain any review flags neutrally. ' +
        'Never recommend approving or rejecting, never state a verdict, never invent facts. At most 10 notes, each under 300 characters; ' +
        'summary under 600 characters; reference = the item line, quotation number or flag concerned. If nothing stands out, say so with no notes.',
      messages: [{ role: 'user', content: JSON.stringify($input.item.json.context) }],
    },
  },
};
