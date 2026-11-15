# Contributing to Naqsh

The authoritative specification is [`Procurement-System-Analysis-Updated.md`](../Procurement-System-Analysis-Updated.md) (v3.0). Work follows its phases (§23) in order and needs explicit owner authorization per phase. Ownership rules are in [`MODULE_OWNERSHIP.md`](MODULE_OWNERSHIP.md).

## 1. Toolchain

| Tool                                         | Version                       | How it's pinned                                                                           |
| -------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------- |
| Node.js                                      | 24.16.0 (24.x)                | `.node-version`; `engines.node` is `>=24 <25`; `engine-strict=true`                       |
| pnpm                                         | **12.17.0**                   | `packageManager` in the root `package.json`, activated via Corepack                       |
| TypeScript                                   | 6.0.3                         | pnpm `catalog` in `pnpm-workspace.yaml` (typescript-eslint supports TypeScript below 6.1) |
| ESLint / typescript-eslint                   | 10.14.0 / 8.72.1              | catalog                                                                                   |
| Prettier                                     | 3.9.10                        | catalog                                                                                   |
| Jest (+ @swc/jest 0.2.39, @swc/core 1.16.21) | 30.5.2                        | catalog                                                                                   |
| PostgreSQL                                   | **18.6** (same as production) | `docker-compose.yml` image; native Windows binaries 18.6                                  |
| n8n                                          | **2.45.7**                    | `docker-compose.yml` image tag. The native runner reads the same tag.                     |

Every version is an exact pin, and the release had been out for at least about two weeks when it was pinned. `pnpm-workspace.yaml` also sets `minimumReleaseAge: 10080` (7 days) as a supply-chain guard, and allows dependency build scripts only for listed packages (`allowBuilds`).

## 2. Repository layout

```text
naqsh/
├── apps/
│   ├── api/                      @naqsh/api: Express 5 backend (F2+)
│   │   ├── prisma/schema/        F1
│   │   └── src/
│   │       ├── core/             F2
│   │       └── modules/<13 modules>/   (see MODULE_OWNERSHIP.md)
│   └── web/                      @naqsh/web: Next.js frontend (F4+)
│       └── src/
│           ├── app/              F4 plus module route folders
│           ├── components/ui/    F4
│           └── features/<module>/
├── packages/
│   ├── contracts/                @naqsh/contracts: F1
│   └── policy/                   @naqsh/policy: F5
├── n8n/workflows/                WF-01..WF-08 JSON (N1+)
├── ops/backup/                   backup job (D3)
├── tooling/                      F0: ESLint guardrail plugin, Jest preset, repo checks, native dev scripts
├── docs/                         CONTRIBUTING, MODULE_OWNERSHIP, readiness, engineering-baseline
├── .github/                      CI workflow, PR template
├── .githooks/pre-push            blocks direct pushes to main (local only)
└── docker-compose.yml            PostgreSQL 18.6 + n8n 2.45.7 (verified in CI)
```

## 3. Naming conventions

| Item                             | Convention                                                             | Example                                      |
| -------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------- |
| Workspace packages               | `@naqsh/<name>`                                                        | `@naqsh/contracts`                           |
| Folders, files, module names     | `kebab-case`                                                           | `ai-support/`, `purchase-request.service.ts` |
| Layer files inside a module      | `<thing>.<layer>.ts` (routes, controller, service, repository, schema) | `requests.service.ts`                        |
| Tests                            | `src/**/__tests__/*.test.ts`                                           | `__tests__/smoke.test.ts`                    |
| Types, classes, React components | `PascalCase`                                                           | `PurchaseRequest`                            |
| Variables, functions             | `camelCase`                                                            | `resolveApprover`                            |
| Constants and env vars           | `UPPER_SNAKE_CASE`                                                     | `N8N_DB_PASSWORD`                            |
| Events                           | `<entity>.<past_action>` (§12.5)                                       | `request.submitted`                          |
| Database tables and columns      | `snake_case` (fixed in F1)                                             | `outbox_events`                              |
| Settings                         | `CFG-xx` ids (§16.3)                                                   | `CFG-05`                                     |

## 4. Git workflow (GitHub Free: owner-approved workaround)

The repository is **private** on **GitHub Free**. Branch protection and rulesets aren't available for private repositories on this plan, so **`main` is NOT technically protected by GitHub.** The owner approved this operational workaround:

1. **Never commit directly to `main`.** The only direct commit was the initial baseline, made to create the branch.
2. **All changes go through a Pull Request** from a branch named `phase/<id>-<name>` (e.g. `phase/f1-domain-contracts`). For small separate changes use `fix/<topic>`, `docs/<topic>`, or `schema/<topic>` for a Schema Change PR.
3. **Merge only after CI is green** (all five jobs). Use squash merges, then delete the branch.
4. **Local pre-push hook.** `pnpm install` runs `tooling/install-git-hooks.mjs`, which sets `core.hooksPath=.githooks`. `.githooks/pre-push` refuses pushes to `main`.
   - **Limitation:** the hook is local only. It can be bypassed (`--no-verify`) and only exists after `pnpm install`. It's a safety net, not enforcement.
5. **Production deployment** will use a **manually triggered workflow** (`workflow_dispatch`, run by the owner) instead of a GitHub Environment approval (D-53 adapted). On GitHub Free, environments aren't available for private repositories, so required reviewers aren't either. **Not configured in F0.**
6. Use one git worktree per Claude Code session (§23.2), for example `git worktree add ../naqsh-f1 -b phase/f1-domain-contracts`.

Commit messages use the Conventional Commits style: `feat(requests): …`, `fix: …`, `docs: …`, `chore: …`, `ci: …`.

## 5. Pull Requests

Use the PR template (`.github/pull_request_template.md`). Each PR:

- stays within its phase's scope and touches only files that phase owns;
- has passing `pnpm verify` locally and green CI;
- contains no secrets, production data or credentials;
- updates the module `README.md` and the catalogs where relevant (Definition of Done, §23.3).

### Schema Change PR rules (§23.2 rule 3)

Shared, frozen files include the Prisma schema, `packages/contracts`, the API, event and permission catalogs, `apps/api/src/core`, `components/ui`, root config and CI. To change one:

1. Stop the phase work and open a **separate, small** PR from `schema/<topic>` containing only that change.
2. Explain why it's needed and which phases are affected.
3. Migrations are **additive only** within a release (§18.2).
4. Schema Change PRs are merged **one at a time**. After each merge, every open phase branch **rebases** onto `main`.

## 6. CI (`.github/workflows/ci.yml`)

CI runs on every PR, on pushes to `main`, and on manual dispatch. It uses GitHub-hosted `ubuntu-24.04` runners only, with no paid services, and actions pinned to commit SHAs.

| Job               | What it verifies                                                                                                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **quality**       | Corepack pnpm 12.17.0 → `pnpm install --frozen-lockfile` → `format:check` → `lint` → `typecheck` → `test` (package smoke tests and repository guardrail tests) → n8n workflow JSON check → `pnpm audit --audit-level=high`                           |
| **secrets**       | gitleaks 8.30.1 (checksum-verified binary) scans the **full git history** with the default rules                                                                                                                                                     |
| **database**      | (F1) PostgreSQL 18.6 service → `pnpm install --frozen-lockfile` (generates the Prisma client) → `pnpm --filter @naqsh/api test:db`: migration 0001 on a fresh database, no schema drift, roles and `audit_logs` protection, constraints and triggers |
| **workflow-lint** | actionlint 1.7.12 on `.github/workflows/*`                                                                                                                                                                                                           |
| **compose**       | `docker compose config` → `up --wait` → both containers `healthy` → PostgreSQL major 18 and the databases exist → n8n `/healthz/readiness` → the n8n DB role **cannot** connect to the app DB → `down --volumes` (always runs)                       |

The `compose` job is where the F0 acceptance criterion "`docker compose up` starts Postgres and n8n" is verified (owner-approved Option A). It uses a throwaway `.env` with random values, never real credentials.

### Lint guardrails (mandatory, §23.5)

`tooling/eslint-plugin-naqsh.mjs` provides two rules, applied last in `eslint.config.mjs` to every JS/TS file:

- `naqsh/no-unsafe-raw-query`: forbids `$queryRawUnsafe` and `$executeRawUnsafe`. Use the tagged-template `$queryRaw` with `Prisma.sql`.
- `naqsh/no-dangerously-set-inner-html`: forbids `dangerouslySetInnerHTML` (as a JSX prop, object key or member access).

`tooling/__tests__/eslint-guardrails.test.mjs` proves both rules fire, that they are errors for every package, and that no file disables them with an inline `eslint-disable` comment. **Never weaken them to make CI pass.**

## 7. Local development on Windows (no Docker Desktop)

Docker Desktop isn't used locally (owner decision). Local development uses **native PostgreSQL 18** and **n8n through Node.js**. Docker Compose stays in the repo and is verified in CI. **Don't run `docker compose up` on these machines.** Never use the Railway production database or any production credential locally.

### 7.1 One-time setup (PowerShell)

```powershell
# 1. pnpm through Corepack (no global npm packages; the shim goes into your user npm folder)
corepack enable pnpm --install-directory "$env:APPDATA\npm"
pnpm --version   # 12.17.0, from packageManager

# 2. Dependencies (also installs the pre-push hook)
pnpm install

# 3. Local environment file: replace every CHANGE_ME with your own random values
Copy-Item .env.example .env
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"   # generate a value
```

> Git Bash note: the Corepack `pnpm` shim may fail under Git Bash with a "Cannot find module …corepack\dist\pnpm.js" path error. Use PowerShell or `cmd` for pnpm commands, or run `corepack pnpm <args>`.

### 7.2 PostgreSQL 18 (native, no installer, no admin rights)

Use the official free PostgreSQL build for Windows from EDB, the distribution linked from postgresql.org. Use the **binaries zip**, which has no installer and no Windows service:

```powershell
$dev = "$env:LOCALAPPDATA\naqsh-dev"
New-Item -ItemType Directory -Force "$dev\downloads", "$dev\pgsql-18.6" | Out-Null
curl.exe -fL -o "$dev\downloads\postgresql-18.6-1-windows-x64-binaries.zip" `
  https://get.enterprisedb.com/postgresql/postgresql-18.6-1-windows-x64-binaries.zip
tar.exe -xf "$dev\downloads\postgresql-18.6-1-windows-x64-binaries.zip" -C "$dev\pgsql-18.6"
& "$dev\pgsql-18.6\pgsql\bin\postgres.exe" --version   # postgres (PostgreSQL) 18.6
```

Then, from the repo root:

```powershell
pnpm dev:postgres init     # once: cluster in %LOCALAPPDATA%\naqsh-dev\pgdata, scram-sha-256, UTF8, localhost only
pnpm dev:postgres start    # starts the server (log: pgdata\server.log)
pnpm dev:postgres setup    # idempotent: creates naqsh_dev + the isolated n8n database and role
pnpm dev:postgres check    # prints server_version and the databases
pnpm dev:postgres stop
```

After an unclean shutdown (for example a power loss), `start` first runs PostgreSQL crash recovery, which can take a minute or two. `start` waits up to 5 minutes. Watch `pgdata\server.log` for `database system is ready to accept connections`.

`setup` runs the same SQL as Docker Compose (`tooling/dev/postgres/sql/create-local-databases.sql`), so local and CI databases match. Set `PG_BIN` / `NAQSH_PGDATA` in `.env` to use other paths. The local cluster uses the deterministic `builtin` `C.UTF-8` locale; production uses `en_US.utf8`.

### 7.3 n8n through Node.js

```powershell
pnpm dev:n8n     # n8n 2.45.7 (tag read from docker-compose.yml) at http://localhost:5678
```

- The first run downloads n8n into the npm cache through `npx`, which takes a few minutes. Nothing is installed globally.
- n8n 2.45.7 needs Node.js ≥ 24, which matches the toolchain.
- n8n stores its data in the local `n8n` database (role `n8n`, which has no access to `naqsh_dev`) and in `%LOCALAPPDATA%\naqsh-dev\n8n`. It listens on `127.0.0.1` only.
- Check it: `curl.exe http://127.0.0.1:5678/healthz/readiness` should return `{"status":"ok"}`.
- **Never** point local n8n at Railway or any production resource.

### 7.4 Everyday commands

```powershell
pnpm verify          # format check + lint + typecheck + tests + n8n workflow check (same as CI "quality")
pnpm format          # apply Prettier
pnpm lint
pnpm typecheck
pnpm test
```

### 7.5 Docker-enabled machines (optional)

On Linux, macOS, or Windows with a working Docker engine: `cp .env.example .env` (replace CHANGE_ME), `docker compose up -d --wait`, `docker compose down -v`. This is exactly what CI runs.
