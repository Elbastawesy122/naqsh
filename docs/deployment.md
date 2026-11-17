# Production deployment

| Item   | Value                                                                                                 |
| ------ | ----------------------------------------------------------------------------------------------------- |
| Spec   | §18.1, §18.2, §19, D-44, D-46, D-52, D-53, T-06, ND-32                                                |
| Files  | `apps/api/Dockerfile`, `.dockerignore`, `apps/api/src/cli/release.ts`, `.github/workflows/deploy.yml` |
| Status | Provisioned 2026-11-17; see §5 for the deployment record                                              |

## 1. Topology

| Piece    | Where                                                                      | Notes                                                                                                                |
| -------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Web      | Vercel Hobby, project `naqsh`, `https://naqsh-sand.vercel.app`             | Root `apps/web`, Node 24.x. Deployment protection on **previews only**; production is public                         |
| API      | Railway service `naqsh-api`, `https://naqsh-api-production.up.railway.app` | Docker image from `apps/api/Dockerfile`. Refuses `/api/*` without the Vercel origin secret; `/healthz` liveness only |
| Database | Railway `Postgres` (18.6), private network only                            | No TCP proxy. The API connects as `naqsh_api` (member of `naqsh_app`, never a superuser)                             |
| Files    | Railway bucket `files` (private)                                           | S3 variables on the API only                                                                                         |
| Backups  | Railway bucket `backups` (private)                                         | Daily dump from the API service (§3)                                                                                 |
| n8n      | Owner's instance, Railway project `friendly-clarity`                       | Public HTTPS + HMAC (ADR-N1-01)                                                                                      |

## 2. Cost control (owner limit: +$5/month for the API service, no plan change)

The service has **hard limits of 0.1 vCPU and 300 MB RAM**, set with `serviceInstanceLimitsUpdate`
and read back. At Railway Hobby rates ($20 per vCPU-month, $10 per GB-month) the worst case is
$2.00 + $3.00 = **$5.00/month**, even if the service used its full allowance all month. Expected use
is about $2 (≈ 150–200 MB, a few % of the CPU cap). No volume, 1 replica, no other resource was
created.

**Memory sizing (fixed 2026-11-17).** About 100 MB of the process is outside the V8 heap, so the
API runs with `--max-old-space-size=128 --max-semi-space-size=4` and without `--enable-source-maps`.
The first setting (a 200 MB old space) let the heap grow lazily until the process reached the
300 MB cap. On 2026-11-17 at 21:36 UTC it sat at 307 MB with the CPU pinned at the 0.1 vCPU cap,
answered nothing for about 12 minutes (n8n: "connection aborted"), and was then restarted. With
the smaller heap V8 collects garbage before the cap is reached, and a real exhaustion exits at once.
Railway's `ON_FAILURE` policy then restarts the service in about a minute.

The heap was not the whole story: with the 128 MB heap the service again reached 307 MB within
eight minutes of test sign-ins. Each sign-in and signup hashes the password with Argon2id (19 MiB,
`crypto.argon2` on the libuv pool). glibc's dynamic mmap threshold moves that buffer into
per-thread malloc arenas that keep it after free, so RSS grew by about 20–30 MB per sign-in. The
image now sets `MALLOC_ARENA_MAX=2`, `MALLOC_MMAP_THRESHOLD_=131072` and
`MALLOC_TRIM_THRESHOLD_=131072`. Allocations of 128 KiB or more stay on mmap and go back to the OS
when freed. Verify after any change with a burst of sign-ins while watching the Railway memory graph.

## 3. OD-7: daily backup without a cron service

The backup cron service of §18.1 would be another billable service. Instead, with
`BACKUP_IN_PROCESS=true`, the API scheduler spawns the tested D3 command `backup.js run-if-due` every
15 minutes. That command:

- does nothing before today's CFG-12 time (02:00 Riyadh);
- does nothing if today's dump already exists in the `backups` bucket (restart-safe, once a day);
- stops after 3 recorded failures in a day (each failure is a `workflow_failures` row, an in-app Admin
  notice, and a WF-03 email);
- otherwise runs the D3 daily backup: `pg_dump` 18 as the read-only role `naqsh_backup`
  (`pg_read_all_data`), SHA-256 sidecar, 30-day retention, incremental file copy.

## 4. Release (each deploy)

Railway builds the image and runs the pre-deploy command `node dist/release.js` inside the private
network, before the new version takes traffic:

1. Roles (T-06): `naqsh_app` (NOLOGIN group), `naqsh_api` (LOGIN, member) and `naqsh_backup` (LOGIN,
   `pg_read_all_data`). Passwords come from the service's own URLs and are never printed.
2. If the schema exists: **backup + checksum verification before migrating** (`backup.js
pre-migration`, §18.2). A failure stops the release and the running version stays.
3. `prisma migrate deploy` as the database owner (`MIGRATOR_DATABASE_URL`). Migrations are additive.
4. The `n8n` integration client from `N8N_INTEGRATION_KEY_SHA256`. Railway holds only the hash; the
   key lives in the n8n credential.

Deploys are manual (D-53): **Actions → Deploy (production) → Run workflow** from `main`, with
`confirm` set to `DEPLOY`. GitHub Free has no required reviewers on private repositories, so the
typed confirmation and main-only rule are the approved workaround. The workflow deploys the API
(`railway up`), then the web (`vercel build` + `deploy --prebuilt`), then runs smoke tests: web
login page, `/api/health` through Vercel, API `/healthz`, and a 403 for a direct `/api/health`.

**Known trade-off:** `MIGRATOR_DATABASE_URL` (the Railway owner role) is a variable of the API
service, because the release step must run in the private network and a separate migration service
would cost extra. The running API never uses it (startup refuses a privileged `DATABASE_URL`). An
attacker with code execution in the API container could read it. Alternative if the owner prefers:
a one-off migration service (small extra cost).

## 5. Deployment record

| Date       | What                                                                                                     | Result                      |
| ---------- | -------------------------------------------------------------------------------------------------------- | --------------------------- |
| 2026-11-17 | Provisioning: `naqsh-api` service, limits, 32 variables, domain; Vercel settings and env; GitHub secrets | Done (values never printed) |
