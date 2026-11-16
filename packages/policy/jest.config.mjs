import preset from '../../tooling/jest.preset.mjs';

/**
 * F5 acceptance criterion (§23.5, §21): full branch coverage of the policy package. `pnpm test`
 * runs with --coverage, so CI fails if any rule loses a covered branch, statement or line.
 * @type {import('jest').Config}
 */
export default {
  ...preset,
  displayName: '@naqsh/policy',
  collectCoverageFrom: ['src/**/*.ts', '!src/**/__tests__/**'],
  coverageReporters: ['text', 'text-summary'],
  coverageThreshold: {
    global: { branches: 100, functions: 100, lines: 100, statements: 100 },
  },
};
