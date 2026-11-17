// Backups and restore records (D3, §19; D-44, D-45, ND-23, ND-24, T-02).
//
// - Database: a `pg_dump` (custom format, compressed) uploaded to the private `backups` bucket as
//   `db/YYYY/MM/naqsh-<utc stamp>.dump` with a `.sha256` file next to it.
// - Retention: dumps older than CFG-12.backup_retention_days (30) are deleted by this job, because
//   Railway buckets have no lifecycle rules (T-02, ND-24). Only keys under `db/` can be deleted.
// - Files: new objects of the `files` bucket are copied to `files/<key>` in the backups bucket
//   (incremental: files are never deleted in normal operation, so "missing" means "new").
// - Failure: a `workflow_failures` row (WF-03 picks it up through N2's exceptions endpoint) and an
//   in-app notice for every Admin.
// - Restore: `recordRestore` writes the audit entry with the executor, time, backup and result
//   plus the reference of the audit export taken before the restore (§19.3 steps 2 and 6).
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  activeUsersWithRoles,
  type Db,
  getSetting,
  type Logger,
  notifyUsers,
  type OpsBucket,
  withTransaction,
  writeAudit,
} from '../../core/index.js';

export const DB_PREFIX = 'db/';
export const FILES_PREFIX = 'files/';

export interface BackupDeps {
  readonly db: Db;
  readonly logger: Logger;
  /** The private backups bucket (delete allowed under `db/` only). */
  readonly backups: OpsBucket;
  /** The files bucket, read-only here; null skips the file copy. */
  readonly files: OpsBucket | null;
  /** Writes a pg_dump (custom format) to `path`. */
  readonly dump: (path: string) => Promise<void>;
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const stampOf = (now: Date) =>
  now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
    .toLowerCase();

export const dumpKeyFor = (now: Date) => {
  const iso = now.toISOString();
  return `${DB_PREFIX}${iso.slice(0, 4)}/${iso.slice(5, 7)}/naqsh-${stampOf(now)}.dump`;
};

export const backupDatabase = async (deps: BackupDeps, now: Date) => {
  const path = join(tmpdir(), `naqsh-backup-${randomUUID()}.dump`);
  try {
    await deps.dump(path);
    const bytes = await readFile(path);
    if (bytes.length === 0) throw new Error('pg_dump produced an empty file');
    const key = dumpKeyFor(now);
    const digest = sha256(bytes);
    await deps.backups.put(key, bytes, 'application/octet-stream');
    const name = key.split('/').pop() ?? key;
    await deps.backups.put(`${key}.sha256`, Buffer.from(`${digest}  ${name}\n`), 'text/plain');
    return { key, sha256: digest, sizeBytes: bytes.length };
  } finally {
    await rm(path, { force: true });
  }
};

/** Verifies a dump against its `.sha256` file (§19.1, before any restore). */
export const verifyBackup = async (backups: OpsBucket, key: string) => {
  const [bytes, sidecar] = await Promise.all([backups.get(key), backups.get(`${key}.sha256`)]);
  const expected = sidecar.toString('utf8').trim().split(/\s+/)[0] ?? '';
  const actual = sha256(bytes);
  return { ok: expected === actual, expected, actual };
};

/** Deletes dumps (and their checksum files) older than `retentionDays`. */
export const pruneBackups = async (backups: OpsBucket, retentionDays: number, now: Date) => {
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  const objects = await backups.list(DB_PREFIX);
  const expired = objects.filter(
    (o) => o.key.endsWith('.dump') && o.lastModified.getTime() < cutoff,
  );
  const deleted: string[] = [];
  for (const dump of expired) {
    await backups.delete(`${dump.key}.sha256`);
    await backups.delete(dump.key);
    deleted.push(dump.key);
  }
  return deleted;
};

/** Copies objects of the files bucket that the backups bucket doesn't hold yet. */
export const copyNewFiles = async (files: OpsBucket, backups: OpsBucket) => {
  const [source, copied] = await Promise.all([
    files.list('attachments/'),
    backups.list(FILES_PREFIX),
  ]);
  const have = new Set(copied.map((o) => o.key.slice(FILES_PREFIX.length)));
  let count = 0;
  for (const object of source) {
    if (have.has(object.key)) continue;
    await backups.put(
      `${FILES_PREFIX}${object.key}`,
      await files.get(object.key),
      'application/octet-stream',
    );
    count += 1;
  }
  return count;
};

export const recordBackupFailure = async (db: Db, error: unknown, now: Date) => {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  await withTransaction(db, async (tx) => {
    await tx.workflowFailure.create({
      data: {
        workflowName: 'backup.daily',
        executionId: `backup-${stampOf(now)}`,
        errorMessage: message,
        occurredAt: now,
      },
    });
    const admins = await activeUsersWithRoles(tx, ['ADMIN']);
    await notifyUsers(tx, admins, {
      type: 'backup.failed',
      title: 'فشلت النسخة الاحتياطية اليومية',
      link: '/admin',
      now,
    });
  });
};

/** One daily run: database dump, retention, file copy. Records a failure and rethrows. */
export const runDailyBackup = async (deps: BackupDeps, now: Date) => {
  try {
    const dump = await backupDatabase(deps, now);
    const retention = await getSetting(deps.db, 'CFG-12.backup_retention_days', deps.logger);
    const pruned = await pruneBackups(deps.backups, retention, now);
    const files = deps.files ? await copyNewFiles(deps.files, deps.backups) : 0;
    deps.logger.info('backup finished', {
      key: dump.key,
      sizeBytes: dump.sizeBytes,
      pruned: pruned.length,
      files,
    });
    return { dump, pruned, files };
  } catch (error) {
    await recordBackupFailure(deps.db, error, now).catch((recordError: unknown) => {
      deps.logger.error('could not record the backup failure', {
        error: recordError instanceof Error ? recordError.message : String(recordError),
      });
    });
    throw error;
  }
};

export interface RestoreRecord {
  readonly executorUserId: string;
  readonly backupKey: string;
  readonly result: 'SUCCEEDED' | 'FAILED';
  readonly auditExportRef: string;
  readonly restoredAt: Date;
  readonly correlationId: string;
}

/** §19.3 step 6: the restore entry with its four fields and the export reference. */
export const recordRestore = async (db: Db, record: RestoreRecord) => {
  const executor = await db.user.findUnique({
    where: { id: record.executorUserId },
    select: { id: true, roles: { select: { role: true } } },
  });
  if (!executor?.roles.some((r) => r.role === 'ADMIN')) {
    throw new Error('The executor must be an existing Admin (§19.3)');
  }
  return withTransaction(db, (tx) =>
    writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: executor.id },
      action: 'system.restored',
      entityType: 'database',
      entityId: null,
      changes: {
        executor: executor.id,
        restoredAt: record.restoredAt.toISOString(),
        backup: record.backupKey,
        result: record.result,
        auditExportRef: record.auditExportRef,
      },
      correlationId: record.correlationId,
      occurredAt: record.restoredAt,
    }),
  );
};
