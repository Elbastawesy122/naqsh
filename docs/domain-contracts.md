# F1: Domain Model & Shared Contracts (verification record)

| Item      | Value                                                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spec      | `Procurement-System-Analysis-Updated.md` §23.5 (F1), §4, §7, §8, §11.3, §12.5–§12.7, §15, §16, §20.1, §21; decisions D-15, D-21, D-27, D-32, D-35, D-43, ND-09, ND-25, ND-26, ND-30, ND-36; T-06 |
| Branch    | `phase/f1-domain-contracts` (PR into `main`)                                                                                                                                                     |
| Updated   | 2026-11-15                                                                                                                                                                                       |
| Rule      | Verified facts only. Anything not executed is marked **Not verified**. No secrets in this file.                                                                                                  |
| Out of F1 | Implementing any endpoint (F2 onward), AI tables (AI1), policy rules (F5), the Express app and core (F2), UI (F4).                                                                               |

## 1. Scope delivered (§23.5 F1)

| Spec item                                                                                                                  | Delivered                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prisma schema for the §15.2 tables (except AI), one file per module                                                        | `apps/api/prisma/schema/*.prisma`: 29 tables, 29 enums, 11 module files + entry file. Prisma 7.10.1, generator `prisma-client` (output git-ignored, generated on install)                      |
| Migration `0001` with raw SQL for DB users, `audit_logs` protection, partial indexes, CHECKs, immutable project/department | `apps/api/prisma/migrations/0001_init/migration.sql`: generated DDL followed by a hand-written section (see `apps/api/prisma/schema/README.md`)                                                |
| Zod contracts per module and the error format                                                                              | `packages/contracts/src/modules/*`, `common.ts`, `errors.ts` (Zod 4.6.7)                                                                                                                       |
| API catalog with permission and owner                                                                                      | `packages/contracts/src/api-catalog.ts` → `docs/api-catalog.md`: 94 MVP endpoints                                                                                                              |
| Permission catalog for the eight roles (§4.2)                                                                              | `packages/contracts/src/permissions.ts`: 36 permissions, attachment visibility (§8.3), step-up list (§14.3); rendered in `docs/api-catalog.md`                                                 |
| Event catalog with envelope and version per event (§12.5)                                                                  | `packages/contracts/src/events.ts` → `docs/events-catalog.md`: 20 events                                                                                                                       |
| Integration API contracts                                                                                                  | `packages/contracts/src/integration.ts`: scopes, claim/result, reports, exceptions, failures, webhook signing, retry schedule                                                                  |
| Factories                                                                                                                  | `apps/api/prisma/factories/index.ts`: users, departments, projects, suppliers, requests with items, approval cycles, attachments, delegations with their document. Synthetic data only (ND-36) |

## 2. Acceptance criteria

| Criterion (§23.5 F1)                                   | Evidence                                                                                                              | Result                       |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| The migration applies to a clean database              | `migration.db.test.ts`: `prisma migrate deploy` on a new database; recorded once; re-run applies nothing              | **Pass** (local); CI: see PR |
| Schema and migration agree                             | `prisma migrate diff --from-config-datasource --to-schema prisma/schema --exit-code` returns 0                        | **Pass** (local)             |
| The `app` user can't `UPDATE` or `DELETE` `audit_logs` | `naqsh_app` gets 42501 on UPDATE, DELETE, TRUNCATE; INSERT and SELECT work; the trigger also blocks the owner         | **Pass** (local)             |
| One active cycle per request                           | Second ACTIVE cycle → unique violation on `approval_cycles_one_active_per_request`; allowed after closing             | **Pass** (local)             |
| No constraint stops one person deciding several steps  | One user approves two steps of one cycle                                                                              | **Pass** (local)             |
| Every endpoint has an owner and a permission           | `contracts.test.ts`: each of the 94 entries has an owner phase, a known permission or access rule, and real contracts | **Pass**                     |
| Owner approval of the contracts                        | Review of this PR                                                                                                     | **Pending (owner)**          |

Tests required by §23.5 F1: migration ✔, database privileges ✔, constraints ✔ (CHECKs, triggers, deferrable FK, numeric(14,2) overflow and rounding), contracts for amounts (every §5.1 boundary) and mandatory fields ✔.

## 3. Verification (2026-11-15)

| Check                                     | Command                                                             | Result                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Format, lint, typecheck, tests, n8n check | `pnpm verify` (Windows 10, Node 24.16.0)                            | **Pass**: 259 tests (api 48, web 17, contracts 139, policy 2, repo 53) |
| Database tests                            | `pnpm --filter @naqsh/api test:db` against native PostgreSQL 18.6   | **Pass**: 40 tests; the throwaway databases were dropped afterwards    |
| Dependency audit                          | `pnpm audit --audit-level=high`                                     | **Pass**: 1 low, 2 moderate (unchanged from F0, dev tooling)           |
| CI                                        | GitHub Actions on the PR (5 jobs, including the new `database` job) | See the PR checks                                                      |

## 4. Interpretations for owner review

Where the spec leaves a detail open, F1 chose the most conservative option that doesn't reopen an approved decision:

1. **`delegations.delegation_type`** (listed in §15.2) is not a separate column. §7.5 and D-17 define the delegation "type" as the authority type (PM, FINANCE, CEO), stored in `authority`. A `requested_by` column records whether the delegator or an Admin filed it (§7.5).
2. **Historical data access** follows the §8.2 matrix (D-32: Finance, CEO, Deputy CEO, Senior Management read; Auditor read and review notes) rather than the shorter list in §20.1/ND-27. Today the result is the same, because CEO and Deputy CEO hold Senior Management (D-15).
3. **Database roles:** the spec's `app` user is the `NOLOGIN` group role `naqsh_app` created by the migration; the API's login role (and its password) and the migrator (database owner) are created per environment out of band (I4 for production). Nothing secret is in the repository.
4. **Request numbers:** `NNNNN` comes from one sequence (`purchase_request_no_seq`, 1–99999) and does not restart each year. ND-30 fixes only the format.
5. **Not database constraints:** the maximum delegation duration (CFG-07 is configurable) and the no-overlap rule for delegations are policy rules for F5/C2. The 5 MB attachment limit **is** a CHECK because §15.2 lists it; raising CFG-03 above 5 MB would need a migration.
6. **Extra guarantees beyond §15.2:** one `PENDING` step per cycle (partial index); every foreign key is `ON DELETE RESTRICT`; attachment category must match its owner (delegation document, legacy evidence).
7. **Step statuses** (§15.2 names the column only): `WAITING`, `PENDING`, `APPROVED`, `REJECTED`, `CLOSED`.
8. **Not in the API catalog yet:** retention review endpoints (§8.2 has no row for them; D3 proposes the permission) and revoking a sensitive role (unspecified; A1 proposes it). Both would be added by Schema Change PRs.

## 5. Shared F0 files changed in this PR

`docs/CONTRIBUTING.md` §5 normally sends shared-file changes to a separate Schema Change PR. They are included here because F1's own acceptance criteria need them in CI, and no other phase branch is open. They can be split out if the owner prefers.

| File                                                            | Change                                                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/ci.yml`                                      | New `database` job: PostgreSQL 18.6 service (trust auth, job-local) running `test:db`                                     |
| `pnpm-workspace.yaml`                                           | `allowBuilds`: `@prisma/engines` (schema engine download) and `prisma` (preinstall check)                                 |
| `.gitignore`, `.prettierignore`, `eslint.config.mjs`            | Ignore the generated Prisma client; Prettier ignores the two generated catalog docs                                       |
| `pnpm-lock.yaml`                                                | New dependencies: `prisma`, `@prisma/client`, `@prisma/adapter-pg` 7.10.1, `zod` 4.6.7, `pg` and `@types/pg` 8.23.1 (dev) |
| `docs/CONTRIBUTING.md`, `docs/MODULE_OWNERSHIP.md`, `README.md` | Five CI jobs; F1 file ownership; status                                                                                   |

## 6. Remaining limitations

- Owner approval of the contracts (an F1 acceptance criterion) happens in the PR review.
- The `docker compose` path still isn't run locally (Docker Desktop excluded); the database tests use native PostgreSQL locally and a service container in CI.
- Prisma prints an "update available 8.0.0-rc" banner; 8.0 is a release candidate and is not used. Pinned at 7.10.1.
- F2 must create the Prisma client with the `@prisma/adapter-pg` driver adapter (Prisma 7), connecting as a login member of `naqsh_app`.
