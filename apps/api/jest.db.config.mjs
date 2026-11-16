// Database tests for the F1 schema and migration (owned by F1). They need a real PostgreSQL 18
// server: NAQSH_TEST_DATABASE_URL (see prisma/schema/README.md). Each run creates and drops its own
// database. Native ESM (the generated Prisma client uses import.meta), run with:
//   pnpm --filter @naqsh/api test:db
/** @type {import('jest').Config} */
export default {
  displayName: '@naqsh/api (database)',
  testEnvironment: 'node',
  // F1 schema tests, plus the F2 core integration tests (src/**/__tests__/*.db.test.ts).
  testMatch: [
    '<rootDir>/prisma/__tests__/**/*.db.test.ts',
    '<rootDir>/src/**/__tests__/**/*.db.test.ts',
  ],
  extensionsToTreatAsEsm: ['.ts'],
  transform: {
    '^.+\\.ts$': [
      '@swc/jest',
      {
        jsc: { parser: { syntax: 'typescript' }, target: 'es2023' },
        module: { type: 'es6' },
      },
    ],
  },
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  testTimeout: 120_000,
  errorOnDeprecated: true,
};
