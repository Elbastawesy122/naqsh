# Naqsh

Procurement management system: purchase requests, approvals under `FIN-POL-007`, delegations, suppliers, audit and n8n notifications.

- **Specification (authoritative):** [`Procurement-System-Analysis-Updated.md`](Procurement-System-Analysis-Updated.md) v3.0
- **How to contribute and run locally:** [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)
- **Who owns which files:** [`docs/MODULE_OWNERSHIP.md`](docs/MODULE_OWNERSHIP.md)
- **Readiness gate (R0):** [`docs/readiness.md`](docs/readiness.md)
- **Engineering baseline (F0):** [`docs/engineering-baseline.md`](docs/engineering-baseline.md)
- **Domain model and contracts (F1):** [`docs/domain-contracts.md`](docs/domain-contracts.md), [`docs/api-catalog.md`](docs/api-catalog.md), [`docs/events-catalog.md`](docs/events-catalog.md)

## Status

| Phase                                 | State                                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------- |
| R0: Readiness Gate                    | Done                                                                                      |
| F0: Repository & Engineering Baseline | Done (PR #1, merged)                                                                      |
| F1: Domain Model & Shared Contracts   | Implemented; in review on PR `phase/f1-domain-contracts`. See `docs/domain-contracts.md`. |
| F2 onward                             | Not started. Each phase needs explicit owner authorization.                               |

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
