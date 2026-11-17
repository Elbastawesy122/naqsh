// WF-04 "Build failure record" (n8n Code node, Run Once for All Items). Plain JS, no require().
// Input: the Error Trigger item ({ execution: { id, error, lastNodeExecuted }, workflow: { name } }).
// Output: the body of POST /integrations/v1/failures. Only the message is sent: no input data, no
// credentials (the error text from n8n never includes credential values).
const input = $('On workflow error').first().json || {};
const execution = input.execution || {};
const workflow = input.workflow || {};
const error = execution.error || input.trigger?.error || {};
const clip = (s, n) => String(s || '').slice(0, n);
return [
  {
    json: {
      workflow_name: clip(workflow.name || 'unknown workflow', 100),
      execution_id: clip(execution.id || `no-execution-${Date.now()}`, 100),
      failed_node: execution.lastNodeExecuted ? clip(execution.lastNodeExecuted, 200) : null,
      error_message: clip(error.message || 'n8n workflow failed', 2000) || 'n8n workflow failed',
      occurred_at: new Date().toISOString(),
    },
  },
];
