// Shared Jest preset for workspace packages (owned by F0).
// TypeScript is transformed with SWC; type checking is done separately by `tsc` (pnpm typecheck).
/** @type {import('jest').Config} */
const preset = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/src/**/__tests__/**/*.test.ts?(x)'],
  transform: {
    '^.+\\.(t|j)sx?$': [
      '@swc/jest',
      {
        jsc: {
          parser: { syntax: 'typescript', tsx: true },
          target: 'es2023',
        },
        module: { type: 'commonjs' },
      },
    ],
  },
  // Allow NodeNext-style ".js" specifiers in TypeScript imports.
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  clearMocks: true,
  errorOnDeprecated: true,
};

export default preset;
