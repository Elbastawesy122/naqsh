import preset from '../../tooling/jest.preset.mjs';

/** @type {import('jest').Config} */
export default {
  ...preset,
  displayName: '@naqsh/web',
  // `@/` is the app's import alias (tsconfig "paths"). `server-only` is resolved by Next.js itself
  // (its compiled copy; the bundle fails if a client module imports it); under Jest it maps to that
  // same empty module. Unit tests cover plain TypeScript and the proxy function; rendering is
  // verified by the Playwright smoke tests in e2e/.
  moduleNameMapper: {
    ...preset.moduleNameMapper,
    '^@/(.*)$': '<rootDir>/src/$1',
    '^server-only$': 'next/dist/compiled/server-only/empty.js',
  },
};
