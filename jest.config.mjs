// Repository-level checks (owned by F0): lint guardrails, ownership and infrastructure pins.
// Runs as native ESM: `pnpm test:repo`.
/** @type {import('jest').Config} */
export default {
  displayName: 'repo',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tooling/__tests__/**/*.test.mjs'],
  transform: {},
  errorOnDeprecated: true,
};
