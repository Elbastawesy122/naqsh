// WF-07 "Build assistant request" (n8n Code node, Run Once for All Items). Plain JS, no require().
// Input: the backend's signed webhook { run_id, question, context }. The context holds only what the
// asking user may read (built by the backend under that user's permissions). Read-only: the
// assistant answers; it can't change anything. Nothing here is stored (ND-16).
const body = ($('Webhook').first().json || {}).body || {};
if (typeof body.question !== 'string' || body.question.length > 1000)
  throw new Error('Invalid question');
return [
  {
    json: {
      anthropic_body: {
        model: 'claude-haiku-5-5',
        max_tokens: 1200,
        output_config: { effort: 'low' },
        system:
          "You are the Naqsh procurement assistant. Answer in Arabic, briefly, using ONLY the JSON context of the user's " +
          'requests and the approval rules given. If the answer is not in the context, say you do not know and suggest ' +
          'opening the request in Naqsh. You cannot approve, reject, edit or cancel anything; never claim you did. ' +
          'Mention request numbers exactly as written.',
        messages: [
          {
            role: 'user',
            content: `السياق (JSON): ${JSON.stringify(body.context)}\n\nالسؤال: ${body.question}`,
          },
        ],
      },
    },
  },
];
