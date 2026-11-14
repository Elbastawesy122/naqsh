// Throwaway-database harness for the F1 database tests (§21.1: a temporary database is created
// and dropped for each run; synthetic data only).
//
// NAQSH_TEST_DATABASE_URL must point to a PostgreSQL 18 server as a role that can CREATE DATABASE
// and CREATE ROLE (a local or CI superuser), connected to a maintenance database such as
// `postgres`. It is never a shared or production database: each run creates and drops its own.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import pg from 'pg';

export const adminUrl = (): string => {
  const url = process.env['NAQSH_TEST_DATABASE_URL'];
  if (!url) {
    throw new Error(
      'NAQSH_TEST_DATABASE_URL is not set. See apps/api/prisma/schema/README.md ("Database tests").',
    );
  }
  return url;
};

const withDatabase = (url: string, database: string) => {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
};

export interface TestDatabase {
  name: string;
  url: string;
  drop: () => Promise<void>;
}

export const createTestDatabase = async (): Promise<TestDatabase> => {
  const name = `naqsh_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  return {
    name,
    url: withDatabase(adminUrl(), name),
    drop: async () => {
      const client = new pg.Client({ connectionString: adminUrl() });
      await client.connect();
      try {
        await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await client.end();
      }
    },
  };
};

/** Runs the Prisma CLI from apps/api against `databaseUrl`. */
export const prisma = (args: string[], databaseUrl: string) => {
  const cli = join(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
};

/** Asserts that `run` fails with the given SQLSTATE (and optionally a message fragment). */
export const expectSqlError = async (
  run: () => Promise<unknown>,
  code: string,
  message?: RegExp,
): Promise<void> => {
  let error: unknown;
  try {
    await run();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeDefined();
  const pgError = error as { code?: string; message?: string };
  expect(pgError.code).toBe(code);
  if (message) expect(pgError.message).toMatch(message);
};
