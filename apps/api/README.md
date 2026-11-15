# @naqsh/api

Backend API: Express 5 and TypeScript, as a modular monolith (D-58, D-60, §16).

| Path                                                                    | Owner                                                |
| ----------------------------------------------------------------------- | ---------------------------------------------------- |
| `src/core/`, `app.ts`                                                   | F2                                                   |
| `prisma/` (schema, migrations, factories, DB tests), `prisma.config.ts` | F1                                                   |
| `src/modules/<module>/`                                                 | That module's phase (see `docs/MODULE_OWNERSHIP.md`) |

**Status:** F0 wiring plus F1: Prisma schema, migration `0001_init`, factories and database tests (details: `prisma/schema/README.md`). The generated Prisma client (`src/generated/prisma`, git-ignored) is rebuilt by `prisma generate` on install. There is no server, route or business logic yet (F2 onward).

| Command           | What it does                                                                       |
| ----------------- | ---------------------------------------------------------------------------------- |
| `pnpm test`       | Unit tests (no database), including the Prisma/contracts enum sync                 |
| `pnpm test:db`    | Migration and constraint tests on a throwaway database (`NAQSH_TEST_DATABASE_URL`) |
| `pnpm db:migrate` | `prisma migrate deploy` against `DATABASE_URL`                                     |
