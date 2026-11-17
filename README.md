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
- **Projects & suppliers (A2):** [`docs/projects-suppliers.md`](docs/projects-suppliers.md)
- **Purchase requests & review flags (B1):** [`docs/purchase-requests.md`](docs/purchase-requests.md)
- **Attachments & file security (B2):** [`docs/attachments.md`](docs/attachments.md)
- **Audit viewer, integrity & export (D1):** [`docs/audit-viewer.md`](docs/audit-viewer.md)
- **Backup, restore & retention (D3):** [`docs/backup-restore.md`](docs/backup-restore.md), runbook [`docs/runbooks/restore.md`](docs/runbooks/restore.md)
- **Reports & executive dashboard (E2):** [`docs/reports.md`](docs/reports.md)
- **Domain model and contracts (F1):** [`docs/domain-contracts.md`](docs/domain-contracts.md), [`docs/api-catalog.md`](docs/api-catalog.md), [`docs/events-catalog.md`](docs/events-catalog.md)

## Status

Per-phase status (implemented, tested, CI, deployed), open owner decisions and external inputs are tracked in one place: [`docs/execution-tracker.md`](docs/execution-tracker.md).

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
