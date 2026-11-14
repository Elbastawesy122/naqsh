// Repository baseline checks for F0: pinned infrastructure, safe env template, ownership docs.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { pinnedN8nVersion, repoRoot } from '../dev/env.mjs';

const read = (path) => readFileSync(join(repoRoot, path), 'utf8');

describe('docker-compose.yml', () => {
  const compose = read('docker-compose.yml');

  it('pins PostgreSQL 18 to an exact minor version', () => {
    expect(compose).toMatch(/image:\s*postgres:18\.\d+\s*$/m);
  });

  it('pins n8n to an exact version (never latest)', () => {
    expect(pinnedN8nVersion()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(compose).not.toMatch(/:latest\b/);
  });

  it('binds published ports to localhost only', () => {
    const ports = [...compose.matchAll(/^\s*-\s*'([^']+:\d+)'\s*$/gm)].map((m) => m[1]);
    expect(ports.length).toBeGreaterThan(0);
    for (const port of ports) expect(port.startsWith('127.0.0.1:')).toBe(true);
  });

  it('defines health checks for postgres and n8n', () => {
    expect(compose.match(/healthcheck:/g)).toHaveLength(2);
  });
});

describe('.env.example', () => {
  const env = read('.env.example');
  const entries = env
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => line.split('=', 2));

  it('contains only CHANGE_ME placeholders for secrets', () => {
    const secrets = entries.filter(([key]) => /PASSWORD|SECRET|TOKEN|KEY/.test(key));
    expect(secrets.length).toBeGreaterThan(0);
    for (const [, value] of secrets) expect(value).toBe('CHANGE_ME');
  });

  it('does not reference production hosts', () => {
    expect(env).not.toMatch(/railway\.(app|internal|com)|rlwy\.net|vercel\.app|storageapi\.dev/i);
  });
});

describe('module ownership documentation', () => {
  const ownership = read('docs/MODULE_OWNERSHIP.md');
  const dirs = (path) =>
    readdirSync(join(repoRoot, path), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);

  it.each(dirs('apps/api/src/modules'))('lists API module "%s"', (name) => {
    expect(ownership).toContain(`apps/api/src/modules/${name}/`);
  });

  it.each(dirs('apps/web/src/features'))('lists web feature "%s"', (name) => {
    expect(ownership).toContain(`apps/web/src/features/${name}/`);
  });

  it.each([
    'packages/contracts/',
    'packages/policy/',
    'apps/api/src/core/',
    'apps/api/prisma/schema/',
    'n8n/workflows/',
    'ops/backup/',
  ])('lists %s', (path) => {
    expect(ownership).toContain(path);
  });
});
