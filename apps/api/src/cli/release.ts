// Production release step (deployment phase; §18.2, T-06, D-53). Runs as Railway's pre-deploy
// command inside the private network, before the new API version starts:
//
//   node dist/release.js
//
// 1. Roles (T-06): the NOLOGIN group `naqsh_app`; the API's LOGIN role (name and password taken from
//    DATABASE_URL, never printed) as a member of it; a read-only LOGIN role for pg_dump
//    (BACKUP_DATABASE_URL, `pg_read_all_data`). Passwords are set from those URLs every release, so
//    rotating a password is a variable change plus a redeploy.
// 2. If the database already holds the schema: a backup with SHA-256 verification BEFORE migrating
//    (§18.2 "pg_dump and checksum before each migration"). A failed backup stops the release.
// 3. `prisma migrate deploy` as the owner (MIGRATOR_DATABASE_URL). Migrations are additive (§18.2).
// 4. The n8n integration client "n8n" with all N1/N2 scopes, from N8N_INTEGRATION_KEY_SHA256 (the
//    key itself lives only in the n8n credential; Railway holds its hash).
// Nothing destructive: no DROP, no data change outside integration_clients.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { INTEGRATION_SCOPES } from '@naqsh/contracts';
import pg from 'pg';
import { z } from 'zod';

import { loadConfig } from '../core/config.js';
import { newCorrelationId } from '../core/context.js';
import { createDbClient } from '../core/db/client.js';
import { createLogger } from '../core/logger.js';
import { withTransaction as withTx } from '../core/db/transaction.js';
import {
  createFirstAdmin,
  issueInvitation,
  mailerFromConfig,
  templates,
} from '../modules/auth/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const apiRoot = join(here, '..');

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  MIGRATOR_DATABASE_URL: z.string().min(1),
  BACKUP_DATABASE_URL: z.string().min(1).optional(),
  N8N_INTEGRATION_KEY_SHA256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

const log = (message: string) => {
  process.stdout.write(`[release] ${message}\n`);
};
const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error(`Unsafe role name "${name}"`);
  return `"${name}"`;
};
const credentialsOf = (url: string) => {
  const parsed = new URL(url);
  return {
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  };
};

const ensureLoginRole = async (
  client: pg.Client,
  url: string,
  options: { memberOf?: string; readAll?: boolean },
) => {
  const { user, password } = credentialsOf(url);
  if (password.length < 24) throw new Error(`Role ${user}: password shorter than 24 characters`);
  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [user]);
  const literal = (await client.query<{ q: string }>('SELECT quote_literal($1) AS q', [password]))
    .rows[0]?.q;
  if (!literal) throw new Error('quote_literal failed');
  const attrs = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  await client.query(
    exists.rowCount
      ? `ALTER ROLE ${ident(user)} WITH ${attrs} PASSWORD ${literal}`
      : `CREATE ROLE ${ident(user)} WITH ${attrs} PASSWORD ${literal}`,
  );
  if (options.memberOf) await client.query(`GRANT ${ident(options.memberOf)} TO ${ident(user)}`);
  if (options.readAll) {
    await client.query(`GRANT pg_read_all_data TO ${ident(user)}`);
    const db = (await client.query<{ d: string }>('SELECT current_database() AS d')).rows[0]?.d;
    if (db) await client.query(`GRANT CONNECT ON DATABASE ${ident(db)} TO ${ident(user)}`);
  }
  log(`role ${user}: ${exists.rowCount ? 'updated' : 'created'}`);
};

const run = (args: string[], env: NodeJS.ProcessEnv, label: string) => {
  log(`${label}…`);
  const result = spawnSync(process.execPath, args, { cwd: apiRoot, env, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${label} failed (exit ${String(result.status)})`);
};

const main = async () => {
  const env = Env.parse(process.env);
  const migrator = new pg.Client({ connectionString: env.MIGRATOR_DATABASE_URL });
  await migrator.connect();
  let hasSchema: boolean;
  try {
    await migrator.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'naqsh_app') THEN
        CREATE ROLE "naqsh_app" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF; END $$`);
    await ensureLoginRole(migrator, env.DATABASE_URL, { memberOf: 'naqsh_app' });
    if (env.BACKUP_DATABASE_URL) {
      await ensureLoginRole(migrator, env.BACKUP_DATABASE_URL, { readAll: true });
    }
    hasSchema =
      (
        await migrator.query<{ t: string | null }>(
          "SELECT to_regclass('public._prisma_migrations')::text AS t",
        )
      ).rows[0]?.t !== null;
  } finally {
    await migrator.end();
  }

  if (hasSchema) {
    run(
      ['--enable-source-maps', join(here, 'backup.js'), 'pre-migration'],
      process.env,
      'backup before migration',
    );
  } else {
    log('empty database: nothing to back up before the first migration');
  }

  run(
    [join(apiRoot, 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'],
    { ...process.env, DATABASE_URL: env.MIGRATOR_DATABASE_URL },
    'prisma migrate deploy',
  );

  if (env.N8N_INTEGRATION_KEY_SHA256) {
    const client = new pg.Client({ connectionString: env.MIGRATOR_DATABASE_URL });
    await client.connect();
    try {
      const result = await client.query(
        `INSERT INTO integration_clients (name, key_hash, scopes) VALUES ('n8n', $1, $2)
         ON CONFLICT (name) DO UPDATE SET key_hash = EXCLUDED.key_hash, scopes = EXCLUDED.scopes,
           revoked_at = NULL
         WHERE integration_clients.key_hash IS DISTINCT FROM EXCLUDED.key_hash
            OR integration_clients.scopes IS DISTINCT FROM EXCLUDED.scopes`,
        [env.N8N_INTEGRATION_KEY_SHA256, [...INTEGRATION_SCOPES]],
      );
      log(`integration client n8n: ${result.rowCount ? 'set' : 'unchanged'}`);
    } finally {
      await client.end();
    }
  }
  await bootstrapFirstAdmin();
  log('done');
};

/**
 * 5. First Admin bootstrap (owner decision 2026-11-17): only when FIRST_ADMIN_EMAIL and
 * FIRST_ADMIN_NAME are set AND the users table is empty (createFirstAdmin refuses otherwise, under a
 * table lock). The invitation goes by email through Resend (D-49); the one-time link is never
 * written to the logs. Remove the two variables after the Admin has signed in.
 */
const bootstrapFirstAdmin = async () => {
  const email = process.env['FIRST_ADMIN_EMAIL']?.trim().toLowerCase();
  const fullName = process.env['FIRST_ADMIN_NAME']?.trim();
  if (!email || !fullName) return;
  const config = loadConfig(process.env);
  const db = createDbClient(config.DATABASE_URL);
  try {
    const logger = createLogger(config.LOG_LEVEL, { service: 'naqsh-release' });
    const mailer = mailerFromConfig(config, logger);
    // Until EX-08, Resend delivers only to the inbox that owns the Resend account; the owner can
    // name that inbox here. It only ever receives the link of THIS still-invited Admin.
    const deliverTo = process.env['FIRST_ADMIN_DELIVER_TO']?.trim().toLowerCase() ?? email;
    if ((await db.user.count()) > 0) {
      const admin = await db.user.findUnique({
        where: { email },
        select: { id: true, status: true },
      });
      if (admin?.status !== 'INVITED' || !process.env['FIRST_ADMIN_DELIVER_TO']) {
        log('first admin: skipped (users already exist)');
        return;
      }
      // Re-issue for an Admin who never activated (previous unused links expire).
      const reissued = await withTx(db, (tx) => issueInvitation(tx, config, admin.id, new Date()));
      const sent = await mailer.send(
        templates.invitation(deliverTo, fullName, reissued.link, config.INVITATION_TTL_HOURS),
      );
      log(
        `first admin: invitation re-issued (user id ${admin.id}); email ${sent ? 'sent' : 'NOT sent'} to the configured inbox; link valid until ${reissued.expiresAt.toISOString()}`,
      );
      return;
    }
    const result = await createFirstAdmin(
      { db, config },
      { email, fullName },
      newCorrelationId(),
      new Date(),
    );
    const sent = await mailer.send(
      templates.invitation(deliverTo, fullName, result.link, config.INVITATION_TTL_HOURS),
    );
    log(
      `first admin: created (user id ${result.userId}); invitation email ${sent ? 'sent' : 'NOT sent'}; link valid until ${result.expiresAt.toISOString()}`,
    );
  } finally {
    await db.$disconnect();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`[release] FAILED: ${error instanceof Error ? error.message : 'unknown'}\n`);
  process.exit(1);
});
