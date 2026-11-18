// WF-08 "Build narrative request" (n8n Code node, Run Once for Each Item). Plain JS, no require().
// Input: { period, context } — the closed monthly report figures (aggregates, no personal data).
const str = { type: 'string' };
const schema = {
  type: 'object',
  properties: { narrative: str, highlights: { type: 'array', items: str } },
  required: ['narrative', 'highlights'],
  additionalProperties: false,
};
return {
  json: {
    anthropic_body: {
      model: 'claude-haiku-5-5',
      max_tokens: 2000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      system:
        'Write a short Arabic summary of a monthly procurement report for senior management, from the figures given only. ' +
        'narrative under 1200 characters; at most 5 highlights, each under 200 characters. No recommendations about specific people. ' +
        'Amounts are in SAR. If the period had no activity, say so.',
      messages: [
        {
          role: 'user',
          content: JSON.stringify({
            period: $input.item.json.period,
            figures: $input.item.json.context,
          }),
        },
      ],
    },
  },
};
