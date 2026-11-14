// Proves the mandatory F0 lint guardrails (spec §23.5) are active and cannot be silently weakened.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

import { ESLint } from 'eslint';

import { repoRoot } from '../dev/env.mjs';

const GUARDRAILS = ['naqsh/no-unsafe-raw-query', 'naqsh/no-dangerously-set-inner-html'];
const eslint = new ESLint({ cwd: repoRoot });

async function ruleIdsFor(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath: join(repoRoot, filePath) });
  return result.messages.map((m) => m.ruleId);
}

describe('lint guardrail: $queryRawUnsafe / $executeRawUnsafe', () => {
  it.each([
    ['member call', 'prisma.$queryRawUnsafe("SELECT 1");'],
    ['execute variant', 'prisma.$executeRawUnsafe("DELETE FROM x");'],
    ['computed access', 'prisma["$queryRawUnsafe"]("SELECT 1");'],
    ['destructuring', 'const { $queryRawUnsafe } = prisma; void $queryRawUnsafe;'],
  ])('rejects %s in JavaScript', async (_label, body) => {
    const ids = await ruleIdsFor(`const prisma = {};\n${body}\n`, 'apps/api/src/sample.mjs');
    expect(ids).toContain('naqsh/no-unsafe-raw-query');
  });

  it('rejects it in TypeScript (type-aware config)', async () => {
    const code = [
      'declare const prisma: { $queryRawUnsafe(sql: string): Promise<unknown> };',
      "void prisma.$queryRawUnsafe('SELECT 1');",
      'export {};',
      '',
    ].join('\n');
    const ids = await ruleIdsFor(code, 'packages/contracts/src/index.ts');
    expect(ids).toContain('naqsh/no-unsafe-raw-query');
  });

  it('allows the safe tagged-template $queryRaw', async () => {
    const ids = await ruleIdsFor(
      'const prisma = {};\nvoid prisma.$queryRaw;\n',
      'apps/api/src/sample.mjs',
    );
    expect(ids).not.toContain('naqsh/no-unsafe-raw-query');
  });
});

describe('lint guardrail: dangerouslySetInnerHTML', () => {
  it.each([
    ['JSX attribute', 'export const A = (p) => <div dangerouslySetInnerHTML={p.html} />;'],
    ['object property', 'export const props = { dangerouslySetInnerHTML: { __html: "x" } };'],
    ['member access', 'export const f = (p) => p.dangerouslySetInnerHTML;'],
  ])('rejects %s', async (_label, code) => {
    const ids = await ruleIdsFor(`${code}\n`, 'apps/web/src/sample.jsx');
    expect(ids).toContain('naqsh/no-dangerously-set-inner-html');
  });
});

describe('guardrails cannot be weakened', () => {
  it.each([
    'apps/api/src/modules/requests/x.ts',
    'apps/web/src/features/requests/x.tsx',
    'packages/policy/src/x.ts',
    'tooling/x.mjs',
  ])('are errors for %s', async (file) => {
    const config = await eslint.calculateConfigForFile(join(repoRoot, file));
    for (const rule of GUARDRAILS) {
      const setting = config.rules?.[rule];
      const severity = Array.isArray(setting) ? setting[0] : setting;
      expect([2, 'error']).toContain(severity);
    }
  });

  it('are never disabled by inline comments', () => {
    const pattern = new RegExp('eslint-' + 'disable[^\\n]*naqsh' + '/');
    const offenders = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.git', 'coverage', 'dist'].includes(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(c|m)?(j|t)sx?$/.test(entry.name) && pattern.test(readFileSync(full, 'utf8'))) {
          offenders.push(relative(repoRoot, full));
        }
      }
    };
    walk(repoRoot);
    expect(offenders).toEqual([]);
  });
});
