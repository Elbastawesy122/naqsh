# @naqsh/api

Backend API: Express 5 and TypeScript, as a modular monolith (D-58, D-60, §16).

| Path                    | Owner                                                |
| ----------------------- | ---------------------------------------------------- |
| `src/core/`, `app.ts`   | F2                                                   |
| `prisma/schema/`        | F1                                                   |
| `src/modules/<module>/` | That module's phase (see `docs/MODULE_OWNERSHIP.md`) |

**Status:** F0 provides only the folder structure, TypeScript, lint and test wiring, and a structure smoke test. There's no server, routes, schema or business logic yet.
