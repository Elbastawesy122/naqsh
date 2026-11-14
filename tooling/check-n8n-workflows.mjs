// CI check for n8n workflow files (spec §18.2: "workflow files check"). Owned by F0.
// Every n8n/workflows/*.json must be valid JSON with the basic shape of an n8n export.
// No workflows exist yet (they arrive from N1 onward); an empty folder passes.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from './dev/env.mjs';

const dir = join(repoRoot, 'n8n', 'workflows');
const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
const problems = [];

for (const name of files) {
  let data;
  try {
    data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  } catch (error) {
    problems.push(`${name}: invalid JSON (${error.message})`);
    continue;
  }
  if (typeof data?.name !== 'string' || data.name.trim() === '')
    problems.push(`${name}: missing "name"`);
  if (!Array.isArray(data?.nodes)) problems.push(`${name}: "nodes" must be an array`);
  if (typeof data?.connections !== 'object' || data.connections === null) {
    problems.push(`${name}: "connections" must be an object`);
  }
}

if (problems.length > 0) {
  console.error(problems.map((p) => `✖ ${p}`).join('\n'));
  process.exit(1);
}
console.log(`✔ n8n workflow files OK (${files.length} checked).`);
