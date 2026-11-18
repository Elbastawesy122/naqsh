# D3: Backup, Restore & Retention (verification record)

| Item   | Value                                                                                                 |
| ------ | ----------------------------------------------------------------------------------------------------- |
| Spec   | `Procurement-System-Analysis-Updated.md` §23.6 (D3), §19, §20.3; D-44, D-45, D-56, ND-23, ND-24, T-02 |
| Branch | `phase/d3-backup`                                                                                     |
| Rule   | Verified facts only. No secrets.                                                                      |

## 1. Scope delivered

| Spec item                     | Where                                           | Notes                                                                                                                                                                                      |
| ----------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Daily `pg_dump` with checksum | `apps/api/src/cli/backup.ts run`, `modules/ops` | Custom-format dump to `db/YYYY/MM/naqsh-<stamp>.dump` in the private `backups` bucket, with a `.sha256` file next to it. Password via `PGPASSWORD`, never on the command line.             |
| 30-day retention              | `pruneBackups`                                  | Railway buckets have no lifecycle rules (T-02, readiness §5), so the job deletes dumps older than CFG-12.backup_retention_days (30). The backups bucket can delete **only under `db/`**.   |
| Incremental file copy         | `copyNewFiles`                                  | New objects of the `files` bucket → `files/<key>` in the backups bucket. The files bucket client has no delete prefix: it can't delete anything.                                           |
| Failure alert                 | `recordBackupFailure`                           | `workflow_failures` row (`backup.daily`, picked up by WF-03 through N2's exceptions endpoint) and an in-app notice to every Admin.                                                         |
| Verification before restore   | `backup.js verify --key`                        | Recomputes SHA-256 and compares with the `.sha256` file.                                                                                                                                   |
| Restore runbook               | `docs/runbooks/restore.md`                      | §19.3 steps with commands.                                                                                                                                                                 |
| Restore entry command         | `backup.js record-restore`                      | Audit `system.restored` with executor (must be an Admin), time, backup and result, plus the audit export reference.                                                                        |
| Retention identification      | job `ops.retention-identification` (daily)      | Closed requests (APPROVED, CANCELLED) older than CFG-12.record_retention_years (new setting, default 3, §20.3) become PENDING `retention_reviews` rows. Idempotent; records are untouched. |
| Disposal disabled             | `modules/ops/retention.service.ts`              | No disposal code path. `DISPOSAL_ENABLED` is a constant `false`; `assertDisposalDisabled()` always throws. Enabling it needs EX-11 and a reviewed code change.                             |
| Backup before each migration  | **Deployment step**                             | `release.js` runs `backup.js pre-migration` (dump + SHA-256 verify) before `prisma migrate deploy` (§18.2). Production 2026-11-18: verified dump, then 0006 applied.                       |
| Review screen                 | **Blocked: OD-6**                               | F1 deferred the retention-review endpoints until the owner decides who reviews and approves (docs/domain-contracts.md §4 item 4).                                                          |

## 2. Acceptance criteria (§23.6 D3)

| Criterion                                            | Result   | Evidence (`apps/api/src/modules/ops/__tests__/backup.db.test.ts`)                                                                         |
| ---------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A backup is created and restored into a temporary DB | **Pass** | Real `pg_dump` → bucket → checksum OK → `pg_restore` into a new database; row counts of `users`, `audit_logs`, `_prisma_migrations` match |
| A modified file fails verification                   | **Pass** | One byte flipped → `ok: false`                                                                                                            |
| Dumps older than 30 days are deleted                 | **Pass** | 40-day-old dump and checksum deleted, 7-day-old kept, `files/` untouched; deleting outside `db/` throws                                   |
| The restore entry has the four fields                | **Pass** | `system.restored` with executor, restoredAt, backup, result (+ export reference); non-Admin executor refused                              |
| Disposal is impossible                               | **Pass** | Constant false; guard always throws; identification only adds review rows                                                                 |

## 3. Restore drill minutes (local, 2026-11-17)

| Item        | Value                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Environment | Developer machine, native PostgreSQL 18.6, throwaway test database with all migrations (0001–0004) and test data                                       |
| Procedure   | `backupDatabase` (real `pg_dump` 18.6) → filesystem bucket → `verifyBackup` OK → `pg_restore` 18.6 into a new database → row-count smoke checks → drop |
| Result      | **Success**                                                                                                                                            |
| Duration    | 40.2 s end to end (low-memory machine; dominated by process start-up)                                                                                  |
| Repeat      | In CI on every PR (PostgreSQL 18 client from PGDG), and in I4 against the real `backups` bucket                                                        |

## 4. Deployment notes

**Superseded by OD-7 (resolved 2026-11-17):** there is no separate cron service. With `BACKUP_IN_PROCESS=true` the API service runs `backup.js run-if-due` every 15 minutes, which takes the daily dump once per Riyadh day ($0 extra; `docs/deployment.md` §3). Production log on 2026-11-18 shows the check answering "Backup already done today". Restore drills never touch production: the real dump → checksum → restore round trip runs in CI on a disposable PostgreSQL in every PR. Variables: `DATABASE_URL` (app role), `BACKUP_DATABASE_URL` (a role able to read every table), `BACKUP_STORAGE_*` for the `backups` bucket and `STORAGE_*` for the `files` bucket (`.env.example`).
