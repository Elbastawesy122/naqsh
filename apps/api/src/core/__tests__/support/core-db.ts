// Integration-test environment for the F2 core (§21.1: real PostgreSQL, throwaway database,
// synthetic data only). Builds on the F1 harness: a new database with the migrations applied.
//
// The API under test connects as a freshly created LOGIN role that is a member of naqsh_app,
// exactly as in production (T-06), never as the superuser. The superuser connection (`admin`)
// is used only to arrange what the app role can't do (tampering, role checks). The role and the
// database are dropped at the end; the random password is never printed.
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';

import { createFactories, type Factories } from '../../../../prisma/factories/index.js';
import {
  adminUrl,
  createTestDatabase,
  prisma,
  type TestDatabase,
} from '../../../../prisma/__tests__/harness.js';
import type { Config } from '../../config.js';
import { createDbClient, type Db } from '../../db/client.js';
import { createLogger } from '../../logger.js';
import type { CoreDeps } from '../../routes/registry.js';

export const ORIGIN_SECRET = `test-${randomBytes(24).toString('hex')}`;
/** The browser-facing origin the tests send in `Origin` (APP_ORIGINS, F3 CSRF check). */
export const APP_ORIGIN = 'https://naqsh.test';

export interface CoreTestEnv {
  readonly database: TestDatabase;
  /** Superuser connection to the test database (arrange/tamper only). */
  readonly admin: pg.Client;
  /** Connection string of the app role (member of naqsh_app). */
  readonly appUrl: string;
  readonly db: Db;
  readonly make: Factories;
  readonly config: Config;
  deps(overrides?: Partial<Omit<CoreDeps, 'config'>> & { config?: Partial<Config> }): CoreDeps;
  teardown(): Promise<void>;
}

export const setupCoreDatabase = async (): Promise<CoreTestEnv> => {
  const database = await createTestDatabase();
  const migrated = prisma(['migrate', 'deploy'], database.url);
  if (migrated.status !== 0) {
    await database.drop();
    throw new Error(`prisma migrate deploy failed:\n${migrated.output}`);
  }

  const admin = new pg.Client({ connectionString: database.url });
  await admin.connect();
  const roleName = `naqsh_api_test_${randomBytes(5).toString('hex')}`;
  const password = randomBytes(24).toString('hex');
  // Identifiers and the password are generated locally (hex only), never user input.
  await admin.query(`CREATE ROLE "${roleName}" LOGIN PASSWORD '${password}' IN ROLE naqsh_app`);

  const appUrl = new URL(database.url);
  appUrl.username = roleName;
  appUrl.password = password;
  const db = createDbClient(appUrl.toString());

  const config: Config = {
    NODE_ENV: 'test',
    PORT: 0,
    DATABASE_URL: appUrl.toString(),
    ORIGIN_SECRET,
    LOG_LEVEL: 'silent',
    RATE_LIMIT_WINDOW_MS: 60_000,
    RATE_LIMIT_MAX: 10_000,
    SCHEDULER_ENABLED: false,
    BACKUP_IN_PROCESS: false,
    LEGACY_EVIDENCE_ENABLED: false,
    AI_CAPABILITIES_RELEASED: false,
    AI_GLOBAL_MONTHLY_CAP_USD: '5',
    DEMO_OPEN_SIGNUP: false,
    DEMO_SIGNUP_ROLES: [],
    APP_ORIGINS: [APP_ORIGIN],
    AUTH_SECRET: `auth-${randomBytes(24).toString('hex')}`,
    TOTP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    INVITATION_TTL_HOURS: 72,
    RESET_TTL_MINUTES: 60,
    AUTH_RATE_LIMIT_WINDOW_MS: 15 * 60_000,
    AUTH_RATE_LIMIT_PER_EMAIL: 10_000,
    AUTH_RATE_LIMIT_PER_CLIENT: 10_000,
    // Uploaded test files go to a throwaway directory (synthetic samples only).
    STORAGE_DRIVER: 'filesystem',
    STORAGE_DIR: join(tmpdir(), `naqsh-test-storage-${randomBytes(6).toString('hex')}`),
    STORAGE_REGION: 'auto',
    STORAGE_FORCE_PATH_STYLE: false,
  };
  const logger = createLogger('silent');

  return {
    database,
    admin,
    appUrl: appUrl.toString(),
    db,
    make: createFactories(db),
    config,
    deps: (overrides = {}) => ({
      db,
      logger,
      now: () => new Date(),
      ...overrides,
      config: { ...config, ...overrides.config },
    }),
    teardown: async () => {
      await db.$disconnect();
      await admin.end();
      await database.drop();
      const cleanup = new pg.Client({ connectionString: adminUrl() });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP ROLE IF EXISTS "${roleName}"`);
      } finally {
        await cleanup.end();
      }
    },
  };
};
