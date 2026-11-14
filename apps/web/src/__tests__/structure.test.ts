import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Feature folders mirror the API modules (§16.4), plus `admin` (A1).
const FEATURES = [
  'admin',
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

describe('@naqsh/web repository structure (spec §16.4)', () => {
  it('has exactly the expected feature folders', () => {
    const found = readdirSync(join(root, 'src/features'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(found).toEqual([...FEATURES]);
  });

  it.each(FEATURES)('feature "%s" has an ownership README', (name) => {
    expect(existsSync(join(root, 'src/features', name, 'README.md'))).toBe(true);
  });

  it.each(['src/app/README.md', 'src/components/ui/README.md'])('has %s', (path) => {
    expect(existsSync(join(root, path))).toBe(true);
  });
});
