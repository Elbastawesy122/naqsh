// Backup and restore commands (D3, §19). Runs as the Railway cron service (daily, CFG-12) and by
// the Admin during a restore (docs/runbooks/restore.md).
//
//   node dist/backup.js run                       daily: dump + checksum, retention, file copy
//   node dist/backup.js pre-migration             backup + checksum verification (release.js, §18.2)
//   node dist/backup.js run-if-due                run once a day after CFG-12 time (OD-7: started
//                                                 by the API scheduler every 15 min, no cron service)
//   node dist/backup.js verify --key <db/...dump> checksum check before a restore
//   node dist/backup.js record-restore --executor <admin user id> --backup <key>
//        --result SUCCEEDED|FAILED --export-ref <key of the audit export taken before>
//
// Variables (Railway service variables; never printed):
//   DATABASE_URL           app login role: status rows, notices, audit entries
//   BACKUP_DATABASE_URL    role used by pg_dump (default DATABASE_URL); needs read access to all
//   PG_DUMP                pg_dump executable (default "pg_dump", PostgreSQL 18 client)
//   BACKUP_STORAGE_*       the private `backups` bucket (DRIVER s3|filesystem, DIR, ENDPOINT,
//                          REGION, BUCKET, ACCESS_KEY_ID, SECRET_ACCESS_KEY, FORCE_PATH_STYLE)
//   STORAGE_*              the `files` bucket, read-only here (optional: no file copy without it)
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { newCorrelationId } from '../core/context.js';
import { createDbClient } from '../core/db/client.js';
import {
  createFilesystemBucket,
  createS3Bucket,
  createLogger,
  type OpsBucket,
} from '../core/index.js';
import { getSetting } from '../core/settings/settings.service.js';
import {
  DB_PREFIX,
  dumpKeyFor,
  recordRestore,
  runDailyBackup,
  verifyBackup,
} from '../modules/ops/index.js';

/** run-if-due gives up for the day after this many recorded failures (each alerts the Admin). */
const MAX_DAILY_ATTEMPTS = 3;

/** Today's CFG-12 backup instant: `HH:MM` Riyadh (UTC+3) on the Riyadh date of `now`. */
export const scheduledBackupAt = (time: string, now: Date): Date => {
  const [h, m] = time.split(':').map(Number);
  const riyadh = new Date(now.getTime() + 3 * 3_600_000);
  return new Date(
    Date.UTC(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate(), h ?? 0, m ?? 0) -
      3 * 3_600_000,
  );
};

const flag = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .default(false);

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  BACKUP_DATABASE_URL: z.string().min(1).optional(),
  PG_DUMP: z.string().min(1).default('pg_dump'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  BACKUP_STORAGE_DRIVER: z.enum(['s3', 'filesystem']).default('s3'),
  BACKUP_STORAGE_DIR: z.string().min(1).default('.backups'),
  BACKUP_STORAGE_ENDPOINT: z.url().optional(),
  BACKUP_STORAGE_REGION: z.string().min(1).default('auto'),
  BACKUP_STORAGE_BUCKET: z.string().min(1).optional(),
  BACKUP_STORAGE_ACCESS_KEY_ID: z.string().min(1).optional(),
  BACKUP_STORAGE_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  BACKUP_STORAGE_FORCE_PATH_STYLE: flag,
  STORAGE_DRIVER: z.enum(['s3', 'filesystem']).optional(),
  STORAGE_DIR: z.string().min(1).default('.storage'),
  STORAGE_ENDPOINT: z.url().optional(),
  STORAGE_REGION: z.string().min(1).default('auto'),
  STORAGE_BUCKET: z.string().min(1).optional(),
  STORAGE_ACCESS_KEY_ID: z.string().min(1).optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  STORAGE_FORCE_PATH_STYLE: flag,
});
type Env = z.infer<typeof Env>;

const bucketFrom = (
  driver: 's3' | 'filesystem',
  values: {
    dir: string;
    endpoint?: string | undefined;
    region: string;
    bucket?: string | undefined;
    key?: string | undefined;
    secret?: string | undefined;
    pathStyle: boolean;
  },
  deletePrefix: string | undefined,
  label: string,
): OpsBucket => {
  if (driver === 'filesystem') return createFilesystemBucket(values.dir, deletePrefix);
  if (!values.endpoint || !values.bucket || !values.key || !values.secret) {
    throw new Error(`${label}: endpoint, bucket and credentials are required for the s3 driver`);
  }
  return createS3Bucket(
    {
      endpoint: values.endpoint,
      region: values.region,
      bucket: values.bucket,
      accessKeyId: values.key,
      secretAccessKey: values.secret,
      forcePathStyle: values.pathStyle,
    },
    deletePrefix,
  );
};

const backupsBucket = (env: Env) =>
  bucketFrom(
    env.BACKUP_STORAGE_DRIVER,
    {
      dir: env.BACKUP_STORAGE_DIR,
      endpoint: env.BACKUP_STORAGE_ENDPOINT,
      region: env.BACKUP_STORAGE_REGION,
      bucket: env.BACKUP_STORAGE_BUCKET,
      key: env.BACKUP_STORAGE_ACCESS_KEY_ID,
      secret: env.BACKUP_STORAGE_SECRET_ACCESS_KEY,
      pathStyle: env.BACKUP_STORAGE_FORCE_PATH_STYLE,
    },
    DB_PREFIX,
    'BACKUP_STORAGE',
  );

const filesBucket = (env: Env) =>
  env.STORAGE_DRIVER === undefined
    ? null
    : bucketFrom(
        env.STORAGE_DRIVER,
        {
          dir: env.STORAGE_DIR,
          endpoint: env.STORAGE_ENDPOINT,
          region: env.STORAGE_REGION,
          bucket: env.STORAGE_BUCKET,
          key: env.STORAGE_ACCESS_KEY_ID,
          secret: env.STORAGE_SECRET_ACCESS_KEY,
          pathStyle: env.STORAGE_FORCE_PATH_STYLE,
        },
        undefined, // the files bucket is never deleted from
        'STORAGE',
      );

/** pg_dump with the password in PGPASSWORD (not on the command line, not in logs). */
const pgDump =
  (executable: string, connectionString: string) =>
  (path: string): Promise<void> => {
    const url = new URL(connectionString);
    const password = decodeURIComponent(url.password);
    url.password = '';
    return new Promise((resolve, reject) => {
      const child = spawn(
        executable,
        [
          '--format=custom',
          '--no-owner',
          '--no-privileges',
          '--file',
          path,
          '--dbname',
          url.toString(),
        ],
        { env: { ...process.env, PGPASSWORD: password }, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`pg_dump exited with ${String(code)}: ${stderr.slice(0, 500)}`));
      });
    });
  };

const main = async () => {
  const [command, ...rest] = process.argv.slice(2);
  const env = Env.parse(process.env);
  const logger = createLogger(env.LOG_LEVEL, { service: 'naqsh-backup' });
  const db = createDbClient(env.DATABASE_URL);
  try {
    if (command === 'run-if-due') {
      const now = new Date();
      const scheduled = scheduledBackupAt(await getSetting(db, 'CFG-12.backup_time', logger), now);
      if (now < scheduled) {
        process.stdout.write(`Backup not due before ${scheduled.toISOString()}\n`);
        return;
      }
      const failures = await db.workflowFailure.count({
        where: { workflowName: 'backup.daily', occurredAt: { gte: scheduled } },
      });
      if (failures >= MAX_DAILY_ATTEMPTS) {
        process.stdout.write(`Backup skipped: ${String(failures)} failed attempts today\n`);
        return;
      }
      const bucket = backupsBucket(env);
      const since = dumpKeyFor(scheduled);
      const months = [
        ...new Set([scheduled, now].map((d) => dumpKeyFor(d).split('/').slice(0, 3).join('/'))),
      ];
      for (const prefix of months) {
        const done = (await bucket.list(`${prefix}/`)).some(
          (o) =>
            o.key.endsWith('.dump') &&
            (o.key.split('/').pop() ?? '') >= (since.split('/').pop() ?? ''),
        );
        if (done) {
          process.stdout.write('Backup already done today\n');
          return;
        }
      }
    }
    if (command === 'run' || command === 'run-if-due') {
      const result = await runDailyBackup(
        {
          db,
          logger,
          backups: backupsBucket(env),
          files: filesBucket(env),
          dump: pgDump(env.PG_DUMP, env.BACKUP_DATABASE_URL ?? env.DATABASE_URL),
        },
        new Date(),
      );
      process.stdout.write(`Backup ${result.dump.key} sha256 ${result.dump.sha256}\n`);
      return;
    }
    if (command === 'pre-migration') {
      // §18.2: a pg_dump with a verified checksum before any migration (run by release.js).
      const backups = backupsBucket(env);
      const result = await runDailyBackup(
        {
          db,
          logger,
          backups,
          files: filesBucket(env),
          dump: pgDump(env.PG_DUMP, env.BACKUP_DATABASE_URL ?? env.DATABASE_URL),
        },
        new Date(),
      );
      const check = await verifyBackup(backups, result.dump.key);
      if (!check.ok) throw new Error(`Pre-migration backup ${result.dump.key}: checksum mismatch`);
      process.stdout.write(
        `Pre-migration backup ${result.dump.key} verified (sha256 ${check.actual})\n`,
      );
      return;
    }
    if (command === 'verify') {
      const { values } = parseArgs({
        args: rest,
        options: { key: { type: 'string' } },
        strict: true,
      });
      if (!values.key) throw new Error('Usage: backup verify --key <db/...dump>');
      const result = await verifyBackup(backupsBucket(env), values.key);
      process.stdout.write(
        `${result.ok ? 'OK' : 'MISMATCH'} expected ${result.expected} actual ${result.actual}\n`,
      );
      if (!result.ok) process.exitCode = 2;
      return;
    }
    if (command === 'record-restore') {
      const { values } = parseArgs({
        args: rest,
        options: {
          executor: { type: 'string' },
          backup: { type: 'string' },
          result: { type: 'string' },
          'export-ref': { type: 'string' },
        },
        strict: true,
      });
      const result =
        values.result === 'SUCCEEDED' || values.result === 'FAILED' ? values.result : null;
      if (!values.executor || !values.backup || !result || !values['export-ref']) {
        throw new Error(
          'Usage: backup record-restore --executor <admin id> --backup <key> --result SUCCEEDED|FAILED --export-ref <key>',
        );
      }
      const entry = await recordRestore(db, {
        executorUserId: values.executor,
        backupKey: values.backup,
        result,
        auditExportRef: values['export-ref'],
        restoredAt: new Date(),
        correlationId: newCorrelationId(),
      });
      process.stdout.write(`Restore recorded as audit entry ${entry.seq.toString()}\n`);
      return;
    }
    throw new Error('Usage: backup run | verify --key <key> | record-restore ...');
  } finally {
    await db.$disconnect();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
