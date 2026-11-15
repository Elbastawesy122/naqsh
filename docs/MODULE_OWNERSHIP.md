# Module and file ownership

Source: `Procurement-System-Analysis-Updated.md` §16.2 (modules), §16.4 (repository layout), §23.2 (parallel-work rules) and the "affected files" row of each phase in §23.5–§23.10.

## Rules (§23.2)

1. **Contracts first.** The schema, contracts, events and permissions are fixed in F1. Policy rules are fixed in F5.
2. **File ownership.** Each module owns its folders. A phase never edits another module's files.
3. **Shared files are frozen once created.** To change one, open a small, separate **Schema Change PR**. These are merged one at a time, and every other phase branch rebases afterwards.
4. **Test data comes from factories.** Phases test with data their factories create, never through another phase's UI or API.
5. **Assembly happens in I1.** A component that appears inside a page owned by another module is built standalone and assembled in I1.
6. **Git.** One branch per phase, `phase/<id>-<name>`, and one worktree per Claude Code session. Rebase after each Schema Change PR. (GitHub cannot protect `main` on this plan; see `CONTRIBUTING.md`.)

A test (`tooling/__tests__/repo-baseline.test.mjs`) fails if any module or feature folder is missing from this document.

## Shared files

| Path                                                                                                                                                                                                                                                                    | Owner                                    | Notes                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Root config: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc.json`, `.editorconfig`, `.gitattributes`, `.gitignore`, `.npmrc`, `.node-version`, `.env.example`, `.gitleaks.toml`, `docker-compose.yml` | **F0**                                   | Frozen after F0. Changes go through a Schema Change PR. Other phases add their own dependencies to their own `package.json`.  |
| `.github/workflows/*`, `.github/pull_request_template.md`, `.githooks/*`                                                                                                                                                                                                | **F0**                                   | Later phases may add jobs through a Schema Change PR. The manual production deploy workflow is added with deployment (D3/I4). |
| `tooling/` (ESLint guardrail plugin, Jest preset, repo checks, native dev scripts)                                                                                                                                                                                      | **F0**                                   | The guardrail rules must never be weakened.                                                                                   |
| `docs/CONTRIBUTING.md`, `docs/MODULE_OWNERSHIP.md`, `docs/engineering-baseline.md`                                                                                                                                                                                      | **F0**                                   |                                                                                                                               |
| `docs/readiness.md`                                                                                                                                                                                                                                                     | **R0**                                   | Historical record                                                                                                             |
| `apps/api/prisma/schema/*`, `apps/api/prisma/migrations/0001_init`, `apps/api/prisma/factories/`, `apps/api/prisma.config.ts`                                                                                                                                           | **F1**                                   | One schema file per module. Frozen after F1.                                                                                  |
| `packages/contracts/`                                                                                                                                                                                                                                                   | **F1**                                   | Zod contracts and events. Frozen after F1.                                                                                    |
| API catalog, event catalog and permission catalog (`docs/api-catalog.md`, `docs/events-catalog.md`, generated from `packages/contracts`); F1 record `docs/domain-contracts.md`                                                                                          | **F1**                                   |                                                                                                                               |
| `apps/api/src/core/`, `app.ts`, route registry                                                                                                                                                                                                                          | **F2**                                   | Frozen after F2                                                                                                               |
| `packages/policy/` and the default setting values                                                                                                                                                                                                                       | **F5**                                   |                                                                                                                               |
| `apps/web` foundation: layout, navigation, route guard, `apps/web/src/components/ui/`, Vercel settings                                                                                                                                                                  | **F4**                                   |                                                                                                                               |
| Request details page                                                                                                                                                                                                                                                    | **B1**                                   |                                                                                                                               |
| `n8n/workflows/`                                                                                                                                                                                                                                                        | **N1**, then each workflow's owner phase | See below                                                                                                                     |
| `ops/backup/`, `ops/*`, deployment flow                                                                                                                                                                                                                                 | **D3**                                   |                                                                                                                               |
| Runbooks and handover docs (`docs/*`, platform settings)                                                                                                                                                                                                                | **I4**                                   |                                                                                                                               |

## API modules: `apps/api/src/modules/<module>/`

| Path                                  | Module (§16.2)                           | Owner phase(s)                                                                       |
| ------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------ |
| `apps/api/src/modules/auth/`          | Identity & Access                        | **F3** (login, MFA, sessions); **A1** (`users*`)                                     |
| `apps/api/src/modules/projects/`      | Projects                                 | **A2**                                                                               |
| `apps/api/src/modules/suppliers/`     | Suppliers                                | **A2**                                                                               |
| `apps/api/src/modules/requests/`      | Purchase Requests                        | **B1**                                                                               |
| `apps/api/src/modules/attachments/`   | Attachments                              | **B2**                                                                               |
| `apps/api/src/modules/approvals/`     | Approvals                                | **C1**. C2 owns only the single pre-defined delegation hook point.                   |
| `apps/api/src/modules/delegations/`   | Delegations                              | **C2**                                                                               |
| `apps/api/src/modules/audit/`         | Audit & Compliance                       | **D1** (viewer, integrity, export); **D3** (retention)                               |
| `apps/api/src/modules/legacy/`        | Legacy                                   | **D2**                                                                               |
| `apps/api/src/modules/ops/`           | Backup, restore and retention operations | **D3**                                                                               |
| `apps/api/src/modules/notifications/` | Notifications & Integration              | **N1**; **N2** (`schedulers/*`)                                                      |
| `apps/api/src/modules/reports/`       | Reports                                  | **E2**                                                                               |
| `apps/api/src/modules/ai-support/`    | AI Support                               | **AI1**; **AI2** (`policy-pack/*`); **AG1**, **AG3** (`assistant/*`) for their parts |

Boundary rules (§16.1): each module exposes only its `index.ts`. No module imports another module's internal files. Request status is changed only by the approvals module, except for drafts and their cancellation.

## Web features: `apps/web/src/features/<module>/`

| Path                                   | Owner phase                                    |
| -------------------------------------- | ---------------------------------------------- |
| `apps/web/src/features/admin/`         | **A1**                                         |
| `apps/web/src/features/auth/`          | **F3** (authentication pages)                  |
| `apps/web/src/features/projects/`      | **A2**                                         |
| `apps/web/src/features/suppliers/`     | **A2**                                         |
| `apps/web/src/features/requests/`      | **B1**                                         |
| `apps/web/src/features/attachments/`   | **B2**                                         |
| `apps/web/src/features/approvals/`     | **C1**                                         |
| `apps/web/src/features/delegations/`   | **C2**                                         |
| `apps/web/src/features/audit/`         | **D1**                                         |
| `apps/web/src/features/legacy/`        | **D2**                                         |
| `apps/web/src/features/ops/`           | **D3**                                         |
| `apps/web/src/features/notifications/` | **N1**                                         |
| `apps/web/src/features/reports/`       | **E2**                                         |
| `apps/web/src/features/ai-support/`    | **AI1** (later AG phases for their components) |

`apps/web/src/app/` route folders: F4 owns the layout and navigation. Each module phase owns its own route folder.

## n8n workflows: `n8n/workflows/`

| File                                                      | Owner   |
| --------------------------------------------------------- | ------- |
| Framework and `wf-01.json` (Notification Dispatcher)      | **N1**  |
| `wf-02.json` … `wf-04.json`                               | **N2**  |
| `ai-reference.json`                                       | **AI1** |
| `wf-05.json`                                              | **AG1** |
| `wf-06.json`                                              | **AG2** |
| `wf-07.json`                                              | **AG3** |
| `wf-08.json` (and changes to `wf-02.json` for narratives) | **AG4** |

## Inferences

The spec does not name owners for these. F0 assigned them, and they can be corrected by a Schema Change PR:

- `apps/web/src/features/<module>/` for modules whose UI isn't named in a phase's affected files. I assigned the owner of the matching API module.
- `apps/web/src/features/notifications/`: N1, for in-app notifications.
