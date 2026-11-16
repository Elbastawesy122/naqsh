import preset from '../../tooling/jest.preset.mjs';

/** @type {import('jest').Config} */
export default {
  ...preset,
  displayName: '@naqsh/api',
  // *.db.test.ts need PostgreSQL and native ESM: they run with jest.db.config.mjs (pnpm test:db).
  testPathIgnorePatterns: ['/node_modules/', '\\.db\\.test\\.ts$'],
};
