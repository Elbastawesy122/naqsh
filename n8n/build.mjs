// Writes n8n/workflows/*.json from n8n/src (N1). Run after changing a workflow or its Code nodes:
//   node n8n/build.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WORKFLOWS } from './src/workflows.mjs';

const out = join(dirname(fileURLToPath(import.meta.url)), 'workflows');
export const render = (workflow) => `${JSON.stringify(workflow, null, 2)}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  for (const [file, workflow] of Object.entries(WORKFLOWS)) {
    writeFileSync(join(out, file), render(workflow));
    console.log(`wrote n8n/workflows/${file}`);
  }
}
