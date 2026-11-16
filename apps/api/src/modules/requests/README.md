# API module: `requests`

| Item           | Value                                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Owner phase(s) | B1                                                                                                                            |
| Responsibility | Purchase request drafts, items, numbering, snapshot, duplicate and split review flags                                         |
| Spec           | §16.2 (modules), §16.4 (repository layout), §23.2 (file ownership)                                                            |
| Status         | B1 implemented: drafts, numbering, totals, scope, supersedes, review flags (`docs/purchase-requests.md`). C1 adds submission. |

Rules:

- Only the owner phase(s) change files in this folder (§23.2 rule 2).
- The module's public surface is its `index.ts` (added by the owner phase). Other modules must never import this module's internal files (§16.1 boundary rules).
- Layers: Routes → Controller → Service → Repository (§16.1).
