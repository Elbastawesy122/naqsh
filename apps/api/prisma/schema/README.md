# Prisma schema: `apps/api/prisma`

| Item           | Value                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------- |
| Owner phase(s) | F1                                                                                          |
| Spec           | §11.3, §15, §16.4, §20.1, §23.2, §23.5 (F1), T-06                                           |
| Status         | **F1 done.** Shared and frozen: changes go through a small, separate Schema Change PR only. |

## Layout

| Path                                   | Content                                                                                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema/schema.prisma`                 | Generator (`prisma-client`, output `src/generated/prisma`, git-ignored) and datasource                                                       |
| `schema/<module>.prisma`               | One file per module: auth, core, projects, suppliers, requests, approvals, delegations, attachments, audit, notifications, legacy            |
| `migrations/0001_init/`                | Generated DDL, then hand-written SQL: roles and grants, append-only `audit_logs`, partial indexes, CHECKs, triggers                          |
| `migrations/0002_restrict_app_delete/` | Revokes DELETE from `naqsh_app` on records kept forever; items deletable only while the request is editable (`docs/domain-contracts.md` §4a) |
| `factories/`                           | Synthetic test-data factories (ND-36) used by every phase's tests                                                                            |
| `__tests__/*.db.test.ts`               | Migration and constraint tests on a throwaway PostgreSQL 18 database                                                                         |
| `../prisma.config.ts`                  | Prisma CLI config; `DATABASE_URL` from the environment only                                                                                  |

All §15.2 tables are here. The AI tables (`ai_settings`, `ai_runs`, `ai_suggestions`, `schema/ai.prisma`) came with their own migration, 0006 (AI1).

## Database roles (T-06, §11.3, §18.1)

| Role                      | How it exists                                                                                                                | Privileges                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| migrator (database owner) | Per environment, out of band (I4 for production). Runs `prisma migrate deploy`. Needs `CREATEROLE` the first time            | Owns every table                                                                                                                                                                                                                                                                                                                                                  |
| `naqsh_app` (group role)  | Created by migration 0001, `NOLOGIN`, not superuser                                                                          | `SELECT, INSERT, UPDATE, DELETE` on business tables, **without DELETE** on users, projects, suppliers, purchase requests, approval cycles/steps, attachments, delegations (+ projects), admin requests and review flags (0002); **`INSERT, SELECT` only on `audit_logs`**; `SELECT, INSERT` only on `import_batches`, `legacy_*`; nothing on `_prisma_migrations` |
| API login role            | Per environment, out of band: `CREATE ROLE <name> LOGIN PASSWORD '…' IN ROLE naqsh_app` (password in Railway variables only) | Inherits `naqsh_app`                                                                                                                                                                                                                                                                                                                                              |

No password or connection string is ever committed. Later migrations grant explicitly on every new table (there are no default privileges), so a missing grant fails in tests instead of silently widening access.

## Guarantees in migration 0001

- `audit_logs`: no `UPDATE`/`DELETE`/`TRUNCATE` privilege for the app role, and a trigger rejecting them for everyone, including the owner (§11.3 layers 1 and 2). The hash chain (layer 3) is written by the F2 audit writer.
- At most one `ACTIVE` approval cycle per request, and one `PENDING` step per cycle (partial unique indexes).
- No constraint stops one person from deciding several steps (D-21). Self-approval is a service rule (§15.3).
- `project_id` and `department_id` of a request never change (trigger, D-08/D-09).
- CHECKs for mandatory reasons (urgent priority, budget overrun, quotation exception, rejection, cancellation, suspension), `numeric(14,2)` amounts ≥ 0, request number format `PR-YYYY-NNNNN`, distinct PMs, maker-checker on admin requests, delegation parties and period, attachment single owner and 5 MB limit, hash formats.
- The delegation document is mandatory: `NOT NULL` plus a `DEFERRABLE` foreign key, so the delegation and its `DELEGATION_DOC` attachment are created in one transaction.
- `purchase_request_no_seq` provides `NNNNN` for request numbers (ND-30).
- Every foreign key is `ON DELETE RESTRICT`: nothing is ever deleted, and history can't be nulled out.

Rules that depend on configurable values or several rows (delegation maximum duration CFG-07, delegation overlap, quotation count, split/duplicate detection) are policy functions (F5) enforced by their modules, not database constraints.

## Commands (run from `apps/api`)

```powershell
pnpm exec prisma validate                       # schema is valid (also runs on every install via generate)
$env:DATABASE_URL = "<local database URL>"; pnpm db:migrate   # apply migrations to a local database
```

To add a migration later (Schema Change PR): generate it with
`prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema --script`, keep it additive, add explicit grants for new tables, and run the database tests.

## Database tests

`pnpm --filter @naqsh/api test:db` creates a database named `naqsh_test_<random>`, applies the migrations with `prisma migrate deploy`, runs the tests and drops it. It needs `NAQSH_TEST_DATABASE_URL`: a URL for a role that can create databases and roles, connected to a maintenance database. Locally that is the native PostgreSQL superuser (`docs/CONTRIBUTING.md` §7); in CI it is the job's own PostgreSQL 18.6 service (`database` job). Never point it at a shared or production server.

```powershell
$env:NAQSH_TEST_DATABASE_URL = "postgresql://postgres:<local password>@127.0.0.1:5432/postgres"
pnpm --filter @naqsh/api test:db
```
