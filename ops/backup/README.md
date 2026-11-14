# Backup job: `ops/backup`

| Item           | Value                                                                              |
| -------------- | ---------------------------------------------------------------------------------- |
| Owner phase(s) | D3                                                                                 |
| Spec           | §19, D-44                                                                          |
| Status         | **Empty.** F0 created this folder to fix ownership. There's no implementation yet. |

Daily `pg_dump` to the private `backups` bucket, 30-day retention with deletion handled by the job, SHA-256 checksums (D-44, ND-24). Not implemented in F0.
