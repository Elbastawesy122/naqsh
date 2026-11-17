// D3 integration tests (real PostgreSQL). Acceptance (§23.6 D3): a backup is created and restored
// into a temporary database; a modified file fails verification; dumps older than 30 days are
// deleted; the restore entry is written with its four fields; disposal is impossible.
//
// The real pg_dump/pg_restore round trip needs PostgreSQL 18 client tools: NAQSH_PG_BIN points at
// their directory (CI installs postgresql-client-18; locally the native install). Without it that
// one test is skipped and says so.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';

import { type CoreTestEnv, setupCoreDatabase } from '../../../core/__tests__/support/core-db.js';
import { createFilesystemBucket, type OpsBucket } from '../../../core/index.js';
import {
  assertDisposalDisabled,
  backupDatabase,
  copyNewFiles,
  DISPOSAL_ENABLED,
  dumpKeyFor,
  identifyEligibleRecords,
  pruneBackups,
  recordRestore,
  runDailyBackup,
  verifyBackup,
} from '../index.js';

const PG_BIN = process.env['NAQSH_PG_BIN'];
const tool = (name: string) =>
  PG_BIN ? join(PG_BIN, process.platform === 'win32' ? `${name}.exe` : name) : name;

let env: CoreTestEnv;
let dir: string;
let backups: OpsBucket;

beforeAll(async () => {
  env = await setupCoreDatabase();
  dir = await mkdtemp(join(tmpdir(), 'naqsh-d3-'));
  backups = createFilesystemBucket(join(dir, 'backups'), 'db/');
});

afterAll(async () => {
  await env.teardown();
  await rm(dir, { recursive: true, force: true });
});

const deps = (dump: (path: string) => Promise<void>, files: OpsBucket | null = null) => ({
  db: env.db,
  logger: env.deps().logger,
  backups,
  files,
  dump,
});

/** pg_dump of the test database through the superuser URL (PGPASSWORD, not argv). */
const realDump = (path: string): Promise<void> => {
  const url = new URL(env.database.url);
  const password = decodeURIComponent(url.password);
  url.password = '';
  const result = spawnSync(
    tool('pg_dump'),
    [
      '--format=custom',
      '--no-owner',
      '--no-privileges',
      '--file',
      path,
      '--dbname',
      url.toString(),
    ],
    { env: { ...process.env, PGPASSWORD: password }, encoding: 'utf8' },
  );
  return result.status === 0
    ? Promise.resolve()
    : Promise.reject(new Error(`pg_dump failed: ${result.stderr.slice(0, 300)}`));
};

const fakeDump = (content: string) => async (path: string) => {
  await writeFile(path, content);
};

describe('backup and restore (§19)', () => {
  (PG_BIN ? it : it.skip)(
    'dumps the database, verifies the checksum and restores it into a temporary database',
    async () => {
      await env.make.user({ roles: ['ADMIN'] });
      const started = Date.now();
      const dump = await backupDatabase(deps(realDump), new Date());
      expect(dump.key).toMatch(/^db\/\d{4}\/\d{2}\/naqsh-\d{8}t\d{6}z\.dump$/);
      expect(await verifyBackup(backups, dump.key)).toMatchObject({ ok: true });

      // Restore into a new temporary database and compare row counts (smoke checks).
      const target = `naqsh_restore_${String(Date.now())}`;
      await env.admin.query(`CREATE DATABASE ${target}`);
      try {
        const file = join(dir, 'restore.dump');
        await writeFile(file, await backups.get(dump.key));
        const url = new URL(env.database.url);
        const password = decodeURIComponent(url.password);
        url.password = '';
        url.pathname = `/${target}`;
        const restored = spawnSync(
          tool('pg_restore'),
          ['--no-owner', '--no-privileges', '--exit-on-error', '--dbname', url.toString(), file],
          { env: { ...process.env, PGPASSWORD: password }, encoding: 'utf8' },
        );
        expect(restored.stderr).toBe('');
        expect(restored.status).toBe(0);
        url.password = encodeURIComponent(password);
        const client = new pg.Client({ connectionString: url.toString() });
        await client.connect();
        try {
          for (const table of ['users', 'audit_logs', '_prisma_migrations']) {
            const [original, copy] = await Promise.all([
              env.admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`),
              client.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`),
            ]);
            expect(copy.rows[0]?.n).toBe(original.rows[0]?.n);
          }
        } finally {
          await client.end();
        }
      } finally {
        await env.admin.query(`DROP DATABASE IF EXISTS ${target} WITH (FORCE)`);
      }
      process.stdout.write(`D3 restore drill (test DB): ${String(Date.now() - started)} ms\n`);
    },
    120_000,
  );

  it('a modified backup file fails verification', async () => {
    const dump = await backupDatabase(
      deps(fakeDump('original bytes')),
      new Date('2031-03-01T00:00:00Z'),
    );
    expect((await verifyBackup(backups, dump.key)).ok).toBe(true);
    const path = join(dir, 'backups', dump.key);
    const bytes = await readFile(path);
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    await writeFile(path, bytes);
    expect(await verifyBackup(backups, dump.key)).toMatchObject({ ok: false });
  });

  it('deletes dumps older than the retention period, keeps the rest and never touches files/', async () => {
    const now = new Date('2031-04-01T02:00:00Z');
    const old = await backupDatabase(deps(fakeDump('old')), new Date('2031-02-01T02:00:00Z'));
    const recent = await backupDatabase(deps(fakeDump('recent')), new Date('2031-03-25T02:00:00Z'));
    const day = 86_400_000;
    for (const key of [old.key, `${old.key}.sha256`]) {
      const path = join(dir, 'backups', key);
      const t = new Date(now.getTime() - 40 * day);
      await utimes(path, t, t);
    }
    // The filesystem bucket dates objects by mtime: place the recent dump 7 days before 'now'.
    for (const key of [recent.key, `${recent.key}.sha256`]) {
      const t = new Date(now.getTime() - 7 * day);
      await utimes(join(dir, 'backups', key), t, t);
    }
    await backups.put('files/attachments/keep-me', Buffer.from('x'), 'application/octet-stream');
    const deleted = await pruneBackups(backups, 30, now);
    expect(deleted).toContain(old.key);
    expect(await backups.exists(old.key)).toBe(false);
    expect(await backups.exists(`${old.key}.sha256`)).toBe(false);
    expect(await backups.exists(recent.key)).toBe(true);
    expect(await backups.exists('files/attachments/keep-me')).toBe(true);
    await expect(backups.delete('files/attachments/keep-me')).rejects.toThrow('not allowed');
  });

  it('copies only new files from the files bucket, which can delete nothing', async () => {
    const files = createFilesystemBucket(join(dir, 'files'));
    await files.put('attachments/a', Buffer.from('a'), 'application/pdf');
    await files.put('attachments/b', Buffer.from('b'), 'application/pdf');
    expect(await copyNewFiles(files, backups)).toBe(2);
    await files.put('attachments/c', Buffer.from('c'), 'application/pdf');
    expect(await copyNewFiles(files, backups)).toBe(1);
    expect((await backups.get('files/attachments/c')).toString()).toBe('c');
    await expect(files.delete('attachments/a')).rejects.toThrow('not allowed');
  });

  it('a failed run is recorded for WF-03 and notified to every Admin', async () => {
    const admin = await env.make.user({ roles: ['ADMIN'] });
    const failing = () => Promise.reject(new Error('pg_dump: connection refused'));
    await expect(runDailyBackup(deps(failing), new Date('2031-05-01T02:00:00Z'))).rejects.toThrow(
      'connection refused',
    );
    const failure = await env.db.workflowFailure.findFirstOrThrow({
      where: { workflowName: 'backup.daily' },
    });
    expect(failure.errorMessage).toContain('connection refused');
    expect(
      await env.db.notification.count({ where: { userId: admin.id, type: 'backup.failed' } }),
    ).toBe(1);
  });

  it('the restore entry carries executor, time, backup and result (§19.3), Admins only', async () => {
    const admin = await env.make.user({ roles: ['ADMIN'] });
    const at = new Date('2031-06-01T09:00:00Z');
    const key = dumpKeyFor(at);
    const entry = await recordRestore(env.db, {
      executorUserId: admin.id,
      backupKey: key,
      result: 'SUCCEEDED',
      auditExportRef: 'audit-exports/before-restore.csv',
      restoredAt: at,
      correlationId: 'restore-test',
    });
    const row = await env.db.auditLog.findUniqueOrThrow({ where: { seq: entry.seq } });
    expect(row.action).toBe('system.restored');
    expect(row.actorUserId).toBe(admin.id);
    expect(row.changes).toEqual({
      executor: admin.id,
      restoredAt: at.toISOString(),
      backup: key,
      result: 'SUCCEEDED',
      auditExportRef: 'audit-exports/before-restore.csv',
    });
    const requester = await env.make.user({ roles: ['REQUESTER'] });
    await expect(
      recordRestore(env.db, {
        executorUserId: requester.id,
        backupKey: key,
        result: 'FAILED',
        auditExportRef: 'x',
        restoredAt: at,
        correlationId: 'x',
      }),
    ).rejects.toThrow('Admin');
  });
});

describe('retention (§20.3)', () => {
  it('lists closed requests past the retention period once; disposal is impossible', async () => {
    const admin = await env.make.user({ roles: ['ADMIN'] });
    const project = await env.make.project();
    const department = await env.make.department();
    const supplier = await env.make.supplier({ createdById: admin.id });
    const make = (status: 'APPROVED' | 'CANCELLED' | 'PENDING_APPROVAL') =>
      env.make.purchaseRequest({
        requesterId: admin.id,
        projectId: project.id,
        departmentId: department.id,
        supplierId: supplier.id,
        status,
      });
    const approved = await make('APPROVED');
    const pending = await make('PENDING_APPROVAL');
    const now = new Date();
    const fourYearsAgo = new Date(now.getTime() - 4 * 365 * 86_400_000);
    await env.admin.query(
      'UPDATE purchase_requests SET updated_at = $1 WHERE id = ANY($2::uuid[])',
      [fourYearsAgo, [approved.id, pending.id]],
    );
    const jobDeps = { db: env.db, logger: env.deps().logger };
    expect(await identifyEligibleRecords(jobDeps, now)).toBeGreaterThanOrEqual(1);
    expect(await identifyEligibleRecords(jobDeps, now)).toBe(0);
    const reviews = await env.db.retentionReview.findMany({
      where: { entityId: { in: [approved.id, pending.id] } },
    });
    expect(reviews.map((r) => r.entityId)).toEqual([approved.id]);
    expect(reviews[0]?.status).toBe('PENDING');
    // The record itself is untouched.
    expect(await env.db.purchaseRequest.count({ where: { id: approved.id } })).toBe(1);

    expect(DISPOSAL_ENABLED).toBe(false);
    expect(() => assertDisposalDisabled()).toThrow('Disposal is disabled');
  });
});
