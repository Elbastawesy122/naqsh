// Structural guarantees of the core that are cheaper to check statically.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { acceptCorrelationId } from '../context.js';
import { secretMatches } from '../http/security.js';

const srcDir = join(process.cwd(), 'src');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });

const isTestCode = (path: string) =>
  /[\\/]__tests__[\\/]/.test(path) || /[\\/]core[\\/]testing[\\/]/.test(path);

describe('internal test sessions are never reachable from the application', () => {
  it('no application file imports core/testing', () => {
    const offenders = sourceFiles(srcDir)
      .filter((path) => !isTestCode(path))
      .filter((path) => /from\s+['"][^'"]*testing\/test-sessions/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(srcDir, path));
    expect(offenders).toEqual([]);
  });

  it('the core public surface does not export test helpers', () => {
    expect(readFileSync(join(srcDir, 'core', 'index.ts'), 'utf8')).not.toMatch(/createTestSession/);
  });
});

describe('origin secret comparison', () => {
  const secret = 'origin-secret-0123456789-0123456789-xyz';
  it.each([
    [secret, true],
    [`${secret}x`, false],
    [secret.slice(0, -1), false],
    ['', false],
    [undefined, false],
  ])('%s → %s', (provided, expected) => {
    expect(secretMatches(provided, secret)).toBe(expected);
  });
});

describe('correlation ids from callers', () => {
  it.each([
    ['cor_abc-123', 'cor_abc-123'],
    ['a'.repeat(100), 'a'.repeat(100)],
    ['a'.repeat(101), undefined],
    ['has space', undefined],
    ['<script>', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('%s → %s', (input, expected) => {
    expect(acceptCorrelationId(input)).toBe(expected);
  });
});
