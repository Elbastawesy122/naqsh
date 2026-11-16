# API core: `apps/api/src/core`

| Item           | Value                                                                      |
| -------------- | -------------------------------------------------------------------------- |
| Owner phase(s) | F2                                                                         |
| Spec           | §8.1, §11, §12.5–§12.7, §14.2–§14.5, §15.3, §16.1–§16.3, §23.2, §23.5 (F2) |
| Status         | **F2 done.** Frozen after F2: later changes go through a Schema Change PR. |
| Record         | `docs/backend-core.md` (scope, decisions, verification, limitations)       |

Modules import the core from `core/index.ts` only (§16.2 boundary rules). Test-only helpers live in `core/testing/` and are never exported from `index.ts`.

## Layout

| Path                                               | What it provides                                                                                                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.ts`                                        | Zod-validated environment (`loadConfig`). Errors name the key, never the value                                                                                                               |
| `logger.ts`, `context.ts`                          | JSON logger; per-request context (correlation id, logger, trusted client address, session)                                                                                                   |
| `errors.ts`                                        | `AppError` (F1 `ErrorCode`), `parseOrThrow` for client input, uniform `ErrorResponse` handler                                                                                                |
| `http/security.ts`                                 | Helmet headers, `X-Origin-Secret` check (constant time), in-memory rate limit                                                                                                                |
| `db/client.ts`, `db/transaction.ts`, `db/locks.ts` | Prisma 7 + `@prisma/adapter-pg`; startup role guard; `withTransaction`; advisory-lock keys                                                                                                   |
| `auth/session.ts`                                  | Reads `naqsh_session` → `sessions.token_hash` (SHA-256 hex), checks expiry/idle/revocation/user, refreshes activity                                                                          |
| `auth/permissions.ts`, `auth/scope.ts`             | `can`, `scopesFor`, step-up flag (F1 catalog only); project scope resolution                                                                                                                 |
| `audit/`                                           | `writeAudit` (hash chain, serialized), `verifyAuditChain`, pure hashing                                                                                                                      |
| `outbox/writer.ts`                                 | `enqueueEvent`: catalog-validated envelope, idempotent, in the caller's transaction                                                                                                          |
| `scheduler/scheduler.ts`                           | `createScheduler`: jobs never overlap (in-process guard + `pg_try_advisory_lock`)                                                                                                            |
| `admin-requests/`                                  | Maker-checker create/decide with row lock and audit; effects applied by A1/A2                                                                                                                |
| `settings/`                                        | Settings infrastructure: `getSetting(s)` with default fallback, audited `updateSetting`. Interim catalog = CFG-09 only; the full catalog and defaults are F5's (`docs/backend-core.md` §3 B) |
| `lookups/lookups.ts`                               | Concise project/supplier/user lists for pickers                                                                                                                                              |
| `routes/registry.ts`                               | Catalog-driven router: guards from the F1 catalog, contract validation, 501 placeholders                                                                                                     |
| `routes/core.routes.ts`                            | F2 endpoints: health, lookups, settings                                                                                                                                                      |
| `testing/test-sessions.ts`                         | `createTestSession` for integration tests (no HTTP route; refuses `NODE_ENV=production`)                                                                                                     |

## Rules for module phases

- **Routes:** add a `RouteImplementation` (`method`, catalog `path`, `handler`) and pass it to `createApp({ routes })`. The registry refuses routes missing from the API catalog and derives the guard (session, MFA, permission, step-up) from the catalog entry. The body is already parsed by the catalog's request contract (`args.body`).
- **Layer 3 (scope):** call `resolveProjectScope(db, session, permission)` and filter every query by it.
- **Writes:** use `withTransaction`; call `writeAudit` and `enqueueEvent` with the same `tx`, audit last (it holds the chain lock until commit). Audited transactions must be READ COMMITTED (the default): `writeAudit` throws `AuditIsolationError` under REPEATABLE READ or SERIALIZABLE, because a stale snapshot could fork the chain.
- **Settings:** read operational values with `getSetting`/`getSettings`; never hard-code a CFG value. Only CFG-09 exists until F5's catalog (`@naqsh/policy`) is wired into `settings/definitions.ts` in a small shared-file PR after F5 merges.
- **Integration API (N1):** `/integrations/v1` is not mounted and has no origin-secret bypass. N1 adds its private-network entry point and service-key authentication (§12.6).
- **Health:** `/api/health` requires `X-Origin-Secret` like every path. Railway's deploy healthcheck sends no custom headers, so don't set `healthcheckPath` to it.
- **Jobs:** register with the scheduler in `server.ts`; the job name is the lock key.
- **Tests:** `createTestSession(db, { userId, reauthAt })` from `core/testing/test-sessions.js`, and `src/core/__tests__/support/core-db.ts` for a migrated throwaway database with an app-role connection.
