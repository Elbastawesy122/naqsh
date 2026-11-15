# @naqsh/contracts

| Item        | Value                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------- |
| Owner phase | **F1** (Domain Model & Shared Contracts)                                                    |
| Spec        | §4, §8, §12.5–§12.7, §14.3, §16, §23.2 rule 1 ("contracts first"), §23.5 (F1)               |
| Status      | **F1 done.** Shared and frozen: changes go through a small, separate Schema Change PR only. |

| File                 | Content                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `src/common.ts`      | `Money` (`"1234.50"`, numeric(14,2), SAR), `Quantity`, `RequestNo`, ids, timestamps, reasons, paging    |
| `src/enums.ts`       | Domain enums, identical to the PostgreSQL enums (a test in `apps/api` enforces it); sensitive roles     |
| `src/errors.ts`      | Uniform error format `{ error: { code, message, correlationId, details? } }` and HTTP status per code   |
| `src/permissions.ts` | Permission catalog for the eight roles (§8.2), attachment visibility (§8.3), step-up list (§14.3)       |
| `src/api-catalog.ts` | Every MVP endpoint with owner phase, module, access rule and contracts; source of `docs/api-catalog.md` |
| `src/events.ts`      | Event envelope and every event with its version and `data` schema (§12.5); `parseEvent`                 |
| `src/integration.ts` | n8n integration API contracts, scopes, webhook signing, outbox retry schedule (§12.6, §12.7)            |
| `src/modules/*.ts`   | Request and response contracts per module                                                               |
| `src/docs.ts`        | Renders `docs/api-catalog.md` and `docs/events-catalog.md`                                              |

Conventions: API bodies are camelCase; event envelopes and the integration API are snake_case, as in §12.5. Inputs are strict objects, so unknown fields (a client-sent total, status or number) are rejected. Totals are computed by the server.

The catalog docs are generated. After changing a catalog, run `UPDATE_CATALOG_DOCS=1 pnpm --filter @naqsh/contracts test` (PowerShell: `$env:UPDATE_CATALOG_DOCS='1'; pnpm --filter @naqsh/contracts test`) and commit the docs; the test fails if they are stale.
