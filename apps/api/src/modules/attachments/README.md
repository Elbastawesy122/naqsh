# API module: `attachments`

| Item           | Value                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| Owner phase(s) | B2                                                                                                        |
| Responsibility | Upload, validation, storage, download and replacement of files                                            |
| Spec           | §16.2 (modules), §16.4 (repository layout), §23.2 (file ownership)                                        |
| Status         | B2 implemented (`docs/attachments.md`): file checks, private-bucket storage, viewing matrix, void/replace |

Rules:

- Only the owner phase(s) change files in this folder (§23.2 rule 2).
- The module's public surface is its `index.ts` (added by the owner phase). Other modules must never import this module's internal files (§16.1 boundary rules).
- Layers: Routes → Controller → Service → Repository (§16.1).
