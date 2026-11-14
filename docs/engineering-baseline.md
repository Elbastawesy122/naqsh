# F0: Repository & Engineering Baseline (verification record)

| Item      | Value                                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------- |
| Spec      | `Procurement-System-Analysis-Updated.md` §16.4, §17, §23.2, §23.5 (F0), §25                              |
| Branch    | `phase/f0-engineering-baseline` → PR #1 into `main`                                                      |
| Updated   | 2026-11-14                                                                                               |
| Rule      | Verified facts only. Anything not executed is marked **Not verified**. No secrets in this file.          |
| Out of F0 | Business logic, Prisma schema, migrations, auth, workflows, n8n business flows, backups, any deployment. |

## 1. F0 acceptance criteria (§23.5)

| Criterion                                                                  | Where verified                          | Result                                             |
| -------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------- |
| Install, lint, typecheck and tests pass **locally**                        | Windows 10, `pnpm verify`               | **Pass** (§4)                                      |
| Install, lint, typecheck and tests pass **in CI**                          | GitHub Actions `quality` job            | **Pass** (§5)                                      |
| `docker compose up` starts Postgres and n8n                                | GitHub Actions `compose` job (Option A) | **Pass** (§5)                                      |
| Secret scan is clean                                                       | GitHub Actions `secrets` job            | **Pass**: no leaks (§5)                            |
| Lint forbids `$queryRawUnsafe` and `dangerouslySetInnerHTML`               | `tooling/__tests__/eslint-guardrails`   | **Pass** (local and CI)                            |
| Smoke test for every package                                               | `src/__tests__` in all 4 packages       | **Pass**                                           |
| Module folders with ownership file                                         | `docs/MODULE_OWNERSHIP.md` + tests      | **Pass**                                           |
| `CONTRIBUTING.md`, PR template, CI                                         | repository                              | **Done**                                           |
| `main` protection and GitHub Environment `production` with manual approval | n/a on GitHub Free (private repo)       | **Replaced** by the owner-approved workaround (§6) |

Docker Desktop is excluded on the developer machine by owner decision (R0 `docs/readiness.md` §11). The `docker compose up` criterion is therefore verified on GitHub's hosted Ubuntu runner (Option A); it is never run locally.

## 2. Deliverables

| Deliverable       | Files                                                                                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pnpm workspace    | `package.json` (`packageManager: pnpm@12.17.0`), `pnpm-workspace.yaml` (catalog pins), `pnpm-lock.yaml`                                                                    |
| Monorepo layout   | `apps/api` (13 modules, `core`, `prisma/schema`), `apps/web` (14 features, `app`, `components/ui`), `packages/contracts`, `packages/policy`, `n8n/workflows`, `ops/backup` |
| TypeScript        | `tsconfig.base.json` (`strict` + extra strict flags), per-package `tsconfig.json` extending it                                                                             |
| ESLint / Prettier | `eslint.config.mjs` (type-aware), `tooling/eslint-plugin-naqsh.mjs` (guardrails), `.prettierrc.json`                                                                       |
| Tests             | `tooling/jest.preset.mjs`, package smoke/structure tests, `tooling/__tests__/*` (repo guardrails)                                                                          |
| Docker Compose    | `docker-compose.yml`: `postgres:18.6`, `n8nio/n8n:2.45.7`, health checks, named volumes, localhost ports. No ClamAV (deferred, D-33/ND-22).                                |
| Env template      | `.env.example`: `CHANGE_ME` placeholders only, no production hosts (enforced by a test)                                                                                    |
| CI                | `.github/workflows/ci.yml`: `quality`, `secrets` (gitleaks), `workflow-lint` (actionlint), `compose`                                                                       |
| Git workflow      | `.githooks/pre-push`, `tooling/install-git-hooks.mjs` (runs on `pnpm install`)                                                                                             |
| Docs              | `docs/CONTRIBUTING.md`, `docs/MODULE_OWNERSHIP.md`, `.github/pull_request_template.md`, this file                                                                          |
| Native local dev  | `tooling/dev/postgres-local.mjs`, `tooling/dev/n8n-local.mjs`, shared SQL `tooling/dev/postgres/sql/`                                                                      |

## 3. Tool versions (developer machine, Windows 10 Pro 19045)

| Tool       | Version                                                                       |
| ---------- | ----------------------------------------------------------------------------- |
| Node.js    | 24.16.0                                                                       |
| npm        | 11.13.0                                                                       |
| Corepack   | 0.35.0                                                                        |
| pnpm       | 12.17.0 (Corepack shim in `%APPDATA%\npm`; works in PowerShell, not Git Bash) |
| Git / gh   | 2.56.1 / 2.103.3                                                              |
| PostgreSQL | 18.6, EDB binaries zip in `%LOCALAPPDATA%\naqsh-dev\pgsql-18.6` (no service)  |
| n8n        | 2.45.7 through `npx` (npm cache, not global)                                  |
| Docker     | Not used (excluded)                                                           |

## 4. Local verification (2026-11-14, after recovery)

| Check              | Command                               | Result                                                                       |
| ------------------ | ------------------------------------- | ---------------------------------------------------------------------------- |
| Install            | `pnpm install --frozen-lockfile`      | Pass, lockfile up to date                                                    |
| Format             | `pnpm format:check`                   | Pass                                                                         |
| Lint               | `pnpm lint` (`--max-warnings=0`)      | Pass                                                                         |
| Typecheck          | `pnpm typecheck`                      | Pass (4 packages)                                                            |
| Tests              | `pnpm test`                           | Pass: 6 suites, 90 tests (api 16, web 17, contracts 2, policy 2, repo 53)    |
| n8n workflow files | `pnpm check:n8n-workflows`            | Pass (0 files; workflows start in N1)                                        |
| PostgreSQL         | `pnpm dev:postgres start/setup/check` | Pass: `server_version=18.6`; databases `n8n`, `naqsh_dev`, `postgres`        |
| n8n role isolation | `psql -U n8n -d naqsh_dev`            | Pass: refused (`permission denied for database "naqsh_dev"`); `-d n8n` works |
| n8n (native)       | `pnpm dev:n8n` + `/healthz/readiness` | **Not verified locally** (see below)                                         |
| Secret scan        | gitleaks                              | **Not run locally** (not installed); verified in CI (§5)                     |

Native n8n: the first `npx n8n@2.45.7` run (download into the npm cache) was stopped by the host because the machine was critically low on memory, before n8n reported ready. It was not retried. The same pinned n8n version is verified healthy against PostgreSQL 18.6 in CI (§5). To verify locally later, with enough free memory: `pnpm dev:n8n`, then `curl.exe http://127.0.0.1:5678/healthz/readiness` should return `{"status":"ok"}`.

## 5. CI verification (GitHub-hosted runners)

PR: https://github.com/Elbastawesy122/naqsh/pull/1, run: https://github.com/Elbastawesy122/naqsh/actions/runs/43634882596 (commit `decb0b1`). All four jobs passed.

| Job                                        | Result   | Evidence from the job log                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install, lint, typecheck, test (`quality`) | **Pass** | Corepack `pnpm --version` → `12.17.0`; frozen install; format, lint, typecheck; tests 16 + 17 + 2 + 2 + 53 = 90 passed; n8n workflow check; `pnpm audit --audit-level=high` passed (1 low, 2 moderate, all in dev tooling, below the gate)                                                                                                                    |
| Secret scan (`secrets`, gitleaks 8.30.1)   | **Pass** | Full history, `2 commits scanned`, `no leaks found`                                                                                                                                                                                                                                                                                                           |
| GitHub workflow files (`workflow-lint`)    | **Pass** | actionlint 1.7.12, no findings                                                                                                                                                                                                                                                                                                                                |
| Docker Compose (`compose`, ~1 min 27 s)    | **Pass** | `docker compose config` valid; `up --wait`; `postgres: healthy`, `n8n: healthy`; `server_version=18.6 (Debian 18.6-1.pgdg13+2)`; databases `n8n`, `naqsh_dev`, `postgres`; n8n `/healthz/readiness` → `{"status":"ok"}`; n8n role refused on `naqsh_dev`, `current_user` = `n8n` on its own DB; cleanup removed both containers, the network and both volumes |

## 6. GitHub Free workflow (owner-approved workaround)

The repository is private on GitHub Free, so branch protection, rulesets and Environments (with required reviewers) are not available. Therefore:

- No direct commits to `main` (only the initial R0 baseline commit). Every change goes through a PR and is merged only after CI is green.
- `.githooks/pre-push` refuses pushes to `main`. **It is local only and can be bypassed** (`--no-verify`, or a clone without `pnpm install`). GitHub does not enforce anything on this plan.
- The spec's "GitHub Environment `production` with manual approval" is replaced by a manually triggered deploy workflow added with deployment (D3/I4). **Nothing is configured for deployment in F0.**

## 7. Recovery record (interrupted F0 run, 2026-11-14)

The machine shut down unexpectedly while F0 was in progress. Findings when work resumed:

- **Git:** branch `phase/f0-engineering-baseline` at `93845c7` (R0 baseline). All F0 files were **untracked**; nothing had been committed or pushed. GitHub had only `main`, no PRs and no workflow runs. The repo was still private.
- **Files:** all configuration, workspace packages, tests, CI, Compose, PR template, hooks, `CONTRIBUTING.md` and `MODULE_OWNERSHIP.md` were complete and consistent. No empty, truncated or temporary files were found. `docs/readiness.md` was unchanged.
- **Missing:** this file (`docs/engineering-baseline.md`), which three documents already referenced.
- **Inaccurate:** `README.md` already said F0 was "Done … verified in CI" although CI had never run. Corrected.
- **Local PostgreSQL:** the cluster had been created and set up before the shutdown. It was left with a stale `postmaster.pid`, and the next start ran crash recovery (~85 s), longer than `pg_ctl`'s default 60 s wait, so `pnpm dev:postgres start` falsely reported failure. Fixed: `start` now waits up to 300 s (`-t 300`), documented in `CONTRIBUTING.md` §7.2. Recovery completed cleanly; `setup` (idempotent) and `check` passed.
- **Local n8n:** the first-run log stopped before n8n reported start-up, and n8n was not in the npm cache, so the native run had never been verified. The re-run after recovery was stopped by low memory (§4).
- After recovery, the F0 work was committed as `decb0b1`, pushed, and opened as PR #1. That commit's copy of this file had broken characters from a Windows PowerShell 5.1 encoding round-trip. A follow-up commit fixed it.

## 8. Remaining limitations (non-blocking)

- `main` is not server-side protected (GitHub Free). Accepted by the owner (R0 §7).
- `docker compose up` is verified in CI, not on the developer machine (Docker Desktop excluded; Option A).
- Secret scanning runs in CI only (no local gitleaks).
- Native n8n on Windows is not yet verified locally (§4). The pinned version is verified in CI.
- `pnpm audit` reports 1 low and 2 moderate advisories in dev tooling. The CI gate is `high`; review them when dependencies are next updated.
