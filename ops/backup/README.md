# Backup job: `ops/backup`

| Item           | Value                                                                     |
| -------------- | ------------------------------------------------------------------------- |
| Owner phase(s) | D3                                                                        |
| Spec           | §19, D-44, D-45, ND-24                                                    |
| Status         | Implemented in D3 (`docs/backup-restore.md`); Railway service not created |

The job's code lives in the API package so it shares the tested storage and audit code:

| Command                                           | Purpose                                                                           |
| ------------------------------------------------- | --------------------------------------------------------------------------------- |
| `node apps/api/dist/backup.js run`                | Daily: `pg_dump` + SHA-256 → `backups` bucket, 30-day retention, new files copied |
| `node apps/api/dist/backup.js verify --key <key>` | Checksum check before a restore                                                   |
| `node apps/api/dist/backup.js record-restore …`   | Restore audit entry (§19.3 step 6)                                                |

Run it as a Railway cron service (`0 23 * * *` UTC = 02:00 Riyadh) built from this repository with the PostgreSQL 18 client installed. Restore procedure: `docs/runbooks/restore.md`.
