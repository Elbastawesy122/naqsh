# Naqsh

Procurement management system: purchase requests, approvals under `FIN-POL-007`, delegations, suppliers, audit and n8n notifications.

- **Specification (authoritative):** [`Procurement-System-Analysis-Updated.md`](Procurement-System-Analysis-Updated.md) v3.0
- **How to contribute and run locally:** [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)
- **Who owns which files:** [`docs/MODULE_OWNERSHIP.md`](docs/MODULE_OWNERSHIP.md)
- **Readiness gate (R0):** [`docs/readiness.md`](docs/readiness.md)
- **Engineering baseline (F0):** [`docs/engineering-baseline.md`](docs/engineering-baseline.md)
- **Execution tracker (all phases, blockers):** [`docs/execution-tracker.md`](docs/execution-tracker.md)
- **Authentication & MFA (F3):** [`docs/auth.md`](docs/auth.md)
- **Users, roles & governance (A1):** [`docs/users-governance.md`](docs/users-governance.md)
- **Domain model and contracts (F1):** [`docs/domain-contracts.md`](docs/domain-contracts.md), [`docs/api-catalog.md`](docs/api-catalog.md), [`docs/events-catalog.md`](docs/events-catalog.md)

## Status

The live, per-phase status (implemented, tested, CI, deployed) is in [`docs/execution-tracker.md`](docs/execution-tracker.md).

| Phase                                      | State                                                             |
| ------------------------------------------ | ----------------------------------------------------------------- |
| R0: Readiness Gate                         | Done ([`docs/readiness.md`](docs/readiness.md))                   |
| F0: Repository & Engineering Baseline      | Done (PR #1)                                                      |
| F1: Domain Model & Shared Contracts        | Done (PR #2)                                                      |
| F2: Backend Core                           | Done (PRs #4, #7; [`docs/backend-core.md`](docs/backend-core.md)) |
| F4: Frontend Foundation                    | Done (PRs #5, #6)                                                 |
| F5: Business Rules & Policy Engine         | Done (PR #3)                                                      |
| F3: Authentication & MFA                   | In review ([`docs/auth.md`](docs/auth.md))                        |
| Group 2, n8n, AI, hardening and deployment | See the tracker                                                   |

## Quick start (Windows, no Docker)

```powershell
corepack enable pnpm --install-directory "$env:APPDATA\npm"
pnpm install
Copy-Item .env.example .env          # replace every CHANGE_ME
pnpm dev:postgres init; pnpm dev:postgres start; pnpm dev:postgres setup
pnpm dev:n8n                         # http://localhost:5678
pnpm verify
```

See `docs/CONTRIBUTING.md` §7 for the PostgreSQL 18.6 binaries download and details.
