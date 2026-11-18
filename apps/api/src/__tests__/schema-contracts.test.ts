import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { ENUMS } from '@naqsh/contracts';

// The PostgreSQL enums (Prisma schema, F1) and the contract enums (@naqsh/contracts, F1) must be
// identical, value for value and in order. Changing either is a Schema Change PR.
const schemaDir = join(process.cwd(), 'prisma', 'schema');
const schema = readdirSync(schemaDir)
  .filter((file) => file.endsWith('.prisma'))
  .map((file) => readFileSync(join(schemaDir, file), 'utf8'))
  .join('\n');

const prismaEnums: Record<string, string[]> = Object.fromEntries(
  [...schema.matchAll(/^enum\s+(\w+)\s*\{([^}]*)\}/gm)].map(
    ([, name, body]): [string, string[]] => [
      name ?? '',
      (body ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^[A-Z][A-Z0-9_]*$/.test(line)),
    ],
  ),
);

describe('Prisma enums match @naqsh/contracts', () => {
  it('declares the same enum names', () => {
    expect(Object.keys(prismaEnums).sort()).toEqual(Object.keys(ENUMS).sort());
  });

  it.each(Object.entries(ENUMS))('%s has the same values', (name, values) => {
    expect(prismaEnums[name]).toEqual([...values]);
  });

  it('keeps one schema file per module plus the entry file', () => {
    expect(
      readdirSync(schemaDir)
        .filter((f) => f.endsWith('.prisma'))
        .sort(),
    ).toEqual([
      'ai.prisma',
      'approvals.prisma',
      'attachments.prisma',
      'audit.prisma',
      'auth.prisma',
      'core.prisma',
      'delegations.prisma',
      'legacy.prisma',
      'notifications.prisma',
      'projects.prisma',
      'requests.prisma',
      'schema.prisma',
      'suppliers.prisma',
    ]);
  });
});
