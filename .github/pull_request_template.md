## Summary

<!-- What does this PR do, and why? -->

- **Phase:** <!-- e.g. F1 — Domain Model & Shared Contracts -->
- **Branch:** <!-- phase/<id>-<name> -->
- **Spec sections:** <!-- e.g. §16.4, §23.5 -->

## Scope and requirements

- [ ] Changes stay inside this phase's scope (spec §23, "Scope" and "Out of scope").
- [ ] Every acceptance criterion for this phase is met, or the unmet ones are listed below with a reason.
- [ ] No business rule hard-coded outside `packages/policy`, and no operational value outside the settings (§16.3).
- [ ] No functionality from a later phase, and no placeholder that pretends a later phase is done.

## File ownership (§23.2, `docs/MODULE_OWNERSHIP.md`)

- [ ] I changed only files owned by this phase.
- [ ] Shared or frozen files (contracts, Prisma schema, `core`, `components/ui`, root config/CI) are **not** changed here, **or** this is a dedicated Schema Change PR (see below).

## Database / schema (fill in if applicable)

- [ ] Not applicable: no schema, migration or contract change.
- [ ] This is a **Schema Change PR**: small, standalone, merged one at a time. Other phase branches rebase afterwards.
- [ ] Migrations are additive only within a release (no dropping a column in the same release that adds its replacement).
- [ ] Migration tested against a fresh local database.

## Tests, lint, typecheck

- [ ] `pnpm verify` passes locally (format, lint, typecheck, tests, n8n workflow check).
- [ ] New or changed behaviour has tests. Sensitive operations have audit entries and tests that prove them (§23.3).
- [ ] CI is green: quality, secret scan, workflow lint, and Docker Compose.

## Security and secrets

- [ ] No secrets, credentials, tokens, connection strings or production data in code, tests, fixtures or logs.
- [ ] Test data comes from factories or is synthetic (ND-36).
- [ ] The lint guardrails (`naqsh/no-unsafe-raw-query`, `naqsh/no-dangerously-set-inner-html`) are untouched and not disabled.
- [ ] Authorization and scope checks are covered where endpoints are added (§23.3).

## Documentation

- [ ] Module `README.md` updated (§23.3).
- [ ] API, event and permission catalogs updated if endpoints or events changed.
- [ ] `docs/CONTRIBUTING.md` / runbooks updated if the developer workflow changed.

## Notes for the reviewer

<!-- Deviations, open questions, follow-ups. -->
