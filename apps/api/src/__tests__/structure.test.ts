import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Module list from spec §16.4. Adding or renaming a module is a Schema Change PR.
const MODULES = [
  'ai-support',
  'approvals',
  'attachments',
  'audit',
  'auth',
  'delegations',
  'legacy',
  'notifications',
  'ops',
  'projects',
  'reports',
  'requests',
  'suppliers',
] as const;

const root = process.cwd();

describe('@naqsh/api repository structure (spec §16.4)', () => {
  it('has exactly the specified module folders', () => {
    const found = readdirSync(join(root, 'src/modules'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(found).toEqual([...MODULES]);
  });

  it.each(MODULES)('module "%s" has an ownership README', (name) => {
    expect(existsSync(join(root, 'src/modules', name, 'README.md'))).toBe(true);
  });

  it.each(['src/core/README.md', 'prisma/schema/README.md'])('has %s', (path) => {
    expect(existsSync(join(root, path))).toBe(true);
  });
});
