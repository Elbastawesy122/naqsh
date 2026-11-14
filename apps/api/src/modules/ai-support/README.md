# API module: `ai-support`

| Item           | Value                                                                              |
| -------------- | ---------------------------------------------------------------------------------- |
| Owner phase(s) | AI1 (foundation); AI2 (`policy-pack/*`); AG1/AG3 (their parts)                     |
| Responsibility | AI settings, suggestions, logs, read tools, assistant token                        |
| Spec           | §16.2 (modules), §16.4 (repository layout), §23.2 (file ownership)                 |
| Status         | **Empty.** F0 created this folder to fix ownership. There's no implementation yet. |

Rules:

- Only the owner phase(s) change files in this folder (§23.2 rule 2).
- The module's public surface is its `index.ts` (added by the owner phase). Other modules must never import this module's internal files (§16.1 boundary rules).
- Layers: Routes → Controller → Service → Repository (§16.1).
