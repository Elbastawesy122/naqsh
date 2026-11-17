// CI check for n8n workflow files (spec §18.2 "workflow files check"; extended by N1).
// Every n8n/workflows/*.json must:
//  - be valid JSON with the shape of an n8n export (name, nodes, connections);
//  - equal the output of n8n/src (so the reviewed source is what gets deployed);
//  - have unique node names and connections that only point at existing nodes;
//  - reference credentials by placeholder only (`@credential:<name>`), never an instance id;
//  - contain nothing that looks like a secret (service keys, Resend keys, bearer tokens).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { render } from '../n8n/build.mjs';
import { WORKFLOWS } from '../n8n/src/workflows.mjs';
import { repoRoot } from './dev/env.mjs';

const dir = join(repoRoot, 'n8n', 'workflows');
const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
const problems = [];

const SECRET_PATTERNS = [
  [/nqk_[A-Za-z0-9_-]{20,}/, 'a Naqsh service key'],
  [/\bre_[A-Za-z0-9]{16,}/, 'a Resend API key'],
  [/Bearer\s+[A-Za-z0-9._-]{16,}/, 'a bearer token'],
  [/sk-[A-Za-z0-9]{20,}/, 'an API secret key'],
];

for (const name of files) {
  const text = readFileSync(join(dir, name), 'utf8');
  let data;
  try {
    data = JSON.parse(text);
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
  if (!Array.isArray(data?.nodes)) continue;

  const source = WORKFLOWS[name];
  if (!source) problems.push(`${name}: not produced by n8n/src/workflows.mjs`);
  else if (render(source) !== text.replace(/\r\n/g, '\n')) {
    problems.push(`${name}: differs from n8n/src (run \`node n8n/build.mjs\`)`);
  }

  const names = new Set();
  for (const node of data.nodes) {
    if (names.has(node.name)) problems.push(`${name}: duplicate node name "${node.name}"`);
    names.add(node.name);
    for (const [type, ref] of Object.entries(node.credentials ?? {})) {
      if (!String(ref?.id ?? '').startsWith('@credential:')) {
        problems.push(
          `${name}: node "${node.name}" ${type} credential must use a @credential: placeholder`,
        );
      }
    }
  }
  for (const [from, outputs] of Object.entries(data.connections ?? {})) {
    if (!names.has(from)) problems.push(`${name}: connection from unknown node "${from}"`);
    for (const branch of outputs.main ?? []) {
      for (const link of branch ?? []) {
        if (!names.has(link.node))
          problems.push(`${name}: connection to unknown node "${link.node}"`);
      }
    }
  }
  for (const [pattern, label] of SECRET_PATTERNS) {
    if (pattern.test(text)) problems.push(`${name}: contains what looks like ${label}`);
  }
}
for (const name of Object.keys(WORKFLOWS)) {
  if (!files.includes(name))
    problems.push(`${name}: in n8n/src but not built (run \`node n8n/build.mjs\`)`);
}

if (problems.length > 0) {
  console.error(problems.map((p) => `✖ ${p}`).join('\n'));
  process.exit(1);
}
console.log(`✔ n8n workflow files OK (${files.length} checked).`);
