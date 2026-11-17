# API module: `audit`

| Item           | Value                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------- |
| Owner phase(s) | D1 (viewer, integrity, export); D3 (retention)                                                |
| Responsibility | Audit log viewing, chain verification, protected export, retention                            |
| Spec           | §16.2 (modules), §16.4 (repository layout), §23.2 (file ownership)                            |
| Status         | D1 implemented (`docs/audit-viewer.md`): query, verification, protected export, daily pin job |

Rules:

- Only the owner phase(s) change files in this folder (§23.2 rule 2).
- The module's public surface is its `index.ts` (added by the owner phase). Other modules must never import this module's internal files (§16.1 boundary rules).
- Layers: Routes → Controller → Service → Repository (§16.1).
