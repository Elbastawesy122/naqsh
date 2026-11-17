# Runbook: restoring the database (§19.3, D-45)

| Item  | Value                                                                                              |
| ----- | -------------------------------------------------------------------------------------------------- |
| Who   | An **Admin** with access to the Railway project `naqsh` (§19.3). A second person observes.         |
| When  | Data loss or corruption that the application can't repair. Never for a routine fix.                |
| Tools | PostgreSQL 18 client (`pg_restore`, `psql`), the API build (`node dist/backup.js`), Railway access |
| Never | Print or paste connection strings or bucket keys into tickets, chats or logs.                      |

Restoring rewinds the audit log to the backup time. The steps below preserve the gap: the entries written after the backup are exported first, a restore entry is written afterwards, and the daily hash pin (`audit.daily_pin`) makes the gap visible to the Auditor.

## Steps

1. **Decide and record.** Write down the reason, the incident reference and the backup to use (`db/YYYY/MM/naqsh-<stamp>.dump` in the private `backups` bucket; list it in the Railway bucket view). Announce a maintenance window and stop the API service (Railway → service → scale to 0), so nothing is written during the restore.
2. **Export the audit entries since the backup.** As the Auditor, open `/audit` → "تصدير محمي" with `fromSeq` = the first entry after the backup time (find it in the viewer by time). Save the CSV and its manifest, then upload both to the `backups` bucket under `audit-exports/<incident>/`. That key is the **export reference** for step 6. (If the API is already down, run the export from a temporary API instance against the damaged database, or export with `psql \copy` and compute the SHA-256 yourself; record which.)
3. **Verify the backup checksum.**
   ```
   node dist/backup.js verify --key db/2031/06/naqsh-20310601t230000z.dump
   ```
   `OK` is required. `MISMATCH` means the file is damaged: choose an older backup and repeat this step.
4. **Restore into a temporary database and check it.** Create a new database (e.g. `naqsh_restore_check`) on the same server, then:
   ```
   pg_restore --no-owner --no-privileges --exit-on-error --dbname "<temporary database URL without password>" naqsh-<stamp>.dump
   ```
   (password through `PGPASSWORD`). Smoke checks: `SELECT count(*) FROM users`, `purchase_requests`, `audit_logs`; the latest `_prisma_migrations` row matches the deployed version; open a few requests. Drop the temporary database afterwards.
5. **Restore production.** With the API stopped, restore into the production database (`pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error`). Re-apply grants if they were not part of the dump (`apps/api/prisma/schema/README.md`, "Database roles"). Start the API and check `/api/health`.
6. **Write the restore entry** (executor, time, backup, result, export reference):
   ```
   node dist/backup.js record-restore --executor <admin user id> --backup <key> --result SUCCEEDED --export-ref audit-exports/<incident>/audit-<from>-<to>.csv
   ```
   Use `--result FAILED` if the restore did not complete, and keep the incident open.
7. **Tell the Auditor.** The next daily pin shows a different last hash than the previous day's email. The Auditor compares it with the export from step 2 and records the review.

## Restore drill

Repeat in D3 (done, see `docs/backup-restore.md` §3) and in I4 against the real bucket: restore the latest backup into a temporary database, run the smoke checks, record the duration and the result.
