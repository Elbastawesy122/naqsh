# Naqsh execution tracker

The single place that shows where the roadmap stands. Source of truth for phases, dependencies and acceptance criteria: `Procurement-System-Analysis-Updated.md` §23. Update this file in every phase PR.

Status legend: **Done** (merged, CI green) · **In PR** · **Next** · **Ready** (dependencies met) · **Waiting** (dependencies not met) · **Blocked** (owner decision or external input needed)

Columns: _Impl_ = implemented, _Local_ = tested locally, _CI_ = verified in CI, _Deployed_ / _Prod_ = deployed / verified in production.

## 0. Resume checkpoint

Read this first after an interruption. Updated at every milestone.

| Item                     | Value                                                                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Last verified completed  | E2 merged (#15, `299b8bf`, CI green)                                                                                                                                             |
| Current phase / task     | Between phases. Group 2 done except C1/C2 (blocked by OD-1/A4) and D2                                                                                                            |
| Branch                   | `main` at `299b8bf` (this checkpoint PR aside)                                                                                                                                   |
| Uncommitted changes      | None                                                                                                                                                                             |
| Latest successful checks | contracts 140; `test:db` E2 5/5, D3 7/7; typecheck + lint clean                                                                                                                  |
| Outstanding failures     | None in CI. Locally, a DB suite occasionally fails at setup under memory pressure and passes on rerun.                                                                           |
| Deployment               | Nothing deployed (Railway API, Vercel, n8n all "Not started", §2)                                                                                                                |
| n8n workflows            | None built or activated (N1 not started; OD-4 for the n8n service)                                                                                                               |
| Next exact action        | Start N1 (n8n integration: outbox sender, integration endpoints, HMAC, WF-01 export) on `phase/n1-integration`; live workflows need OD-4. Then D2 (historical import, EX-10), N2 |
| Local machine notes      | Native PG via `pnpm dev:postgres start`; DB tests through a node wrapper that loads `.env` without printing it; run heavy jobs one at a time                                     |

## 1. Phases

| ID  | Phase                                 | Depends on        | Status       | PR     | Impl | Local | CI  | Deployed | Prod | Notes                                                              |
| --- | ------------------------------------- | ----------------- | ------------ | ------ | ---- | ----- | --- | -------- | ---- | ------------------------------------------------------------------ |
| R0  | Readiness Gate                        | —                 | Done         | —      | n/a  | n/a   | n/a | n/a      | n/a  | `docs/readiness.md`                                                |
| F0  | Repository & Engineering Baseline     | R0                | Done         | #1     | ✔    | ✔     | ✔   | —        | —    | `docs/engineering-baseline.md`                                     |
| F1  | Domain Model & Shared Contracts       | F0                | Done         | #2     | ✔    | ✔     | ✔   | —        | —    | `docs/domain-contracts.md`                                         |
| F2  | Backend Core                          | F1                | Done         | #4, #7 | ✔    | ✔     | ✔   | —        | —    | `docs/backend-core.md`                                             |
| F4  | Frontend Foundation                   | F1                | Done         | #5, #6 | ✔    | ✔     | ✔   | —        | —    | Deployment acceptance moved to the Deployment step (owner)         |
| F5  | Business Rules & Policy Engine        | F1                | Done         | #3     | ✔    | ✔     | ✔   | —        | —    | A4 deferred to C1                                                  |
| F3  | Authentication & MFA                  | F2, F4            | Done         | #8     | ✔    | ✔     | ✔   | —        | —    | `docs/auth.md`. T-05 needs a deployment                            |
| A1  | Users, Roles & Governance             | F3                | Done         | #9     | ✔    | ✔     | ✔   | —        | —    | `docs/users-governance.md`. Sensitive-role revocation: OD-5        |
| A2  | Projects & Suppliers                  | F3                | Done         | #10    | ✔    | ✔     | ✔   | —        | —    | `docs/projects-suppliers.md`                                       |
| B1  | Purchase Requests & Review Flags      | F3, F5            | Done         | #11    | ✔    | ✔     | ✔   | —        | —    | `docs/purchase-requests.md`                                        |
| B2  | Attachments & File Security           | F3                | Done         | #12    | ✔    | ✔     | ✔   | —        | —    | `docs/attachments.md`. Production upload acceptance needs **T-05** |
| C1  | Approval Workflow                     | F3, F5            | **Blocked**  |        |      |       |     |          |      | Owner decision **A4** must be documented first                     |
| C2  | Delegations                           | C1                | Waiting (C1) |        |      |       |     |          |      |                                                                    |
| D1  | Audit Viewer, Integrity & Export      | F3                | Done         | #13    | ✔    | ✔     | ✔   | —        | —    | `docs/audit-viewer.md`. Daily pin event for WF-03 (N2)             |
| D2  | Historical Data Migration             | F3                | Ready        |        |      |       |     |          |      | EX-10 confirmed; WhatsApp evidence in production needs EX-12       |
| D3  | Backup, Restore & Retention           | F2                | Done         | #14    | ✔    | ✔     | ✔   | —        | —    | `docs/backup-restore.md`. Review screen: OD-6. Cron service: OD-7  |
| E2  | Reports & Executive Dashboard         | F3                | Done         | #15    | ✔    | ✔     | ✔   | —        | —    | `docs/reports.md`                                                  |
| N1  | n8n Integration & Event Notifications | F2                | Ready        |        |      |       |     |          |      | Email to non-owner addresses needs EX-08                           |
| N2  | Scheduling, Escalation & Monitoring   | N1, F5            | Waiting (N1) |        |      |       |     |          |      |                                                                    |
| AI1 | AI Foundation in n8n                  | N1, B2            | Waiting      |        |      |       |     |          |      | Release 2                                                          |
| AI2 | Policy Pack & Evaluation              | AI1               | Waiting      |        |      |       |     |          |      | Release 2                                                          |
| AG1 | Document Intelligence (WF-05)         | AI1, AI2          | Waiting      |        |      |       |     |          |      | Release 2                                                          |
| AG2 | Compliance & Risk Review (WF-06)      | AG1, B1, C1       | Waiting      |        |      |       |     |          |      | Release 3                                                          |
| AG3 | Procurement Assistant (WF-07)         | AI1, AI2, C2      | Waiting      |        |      |       |     |          |      | Release 3                                                          |
| AG4 | Insights & Ops Narratives (WF-08)     | AI1, E2, N2       | Waiting      |        |      |       |     |          |      | Release 4                                                          |
| I1  | Integration & E2E (MVP)               | Group 2 + Group 3 | Waiting      |        |      |       |     |          |      |                                                                    |
| I2  | Security & Authorization Review       | I1                | Waiting      |        |      |       |     |          |      |                                                                    |
| I3  | Performance & Failure Scenarios       | I1                | Waiting      |        |      |       |     |          |      | EX-07 for volumes (else a documented test value)                   |
| I4  | Production Readiness & Handover       | I2, I3            | Waiting      |        |      |       |     |          |      | Real operation needs EX-01…EX-06, EX-08                            |
| I5  | AI Release Gate                       | AG + I4           | Waiting      |        |      |       |     |          |      | Needs EX-13, EX-18 before any AI goes live                         |

## 2. Deployment

| Item                                         | Status      | Notes                                                                                                                                                                              |
| -------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Railway API service                          | Not started | Existing project `naqsh`; Postgres 18.6 private; buckets `files`, `backups`. Billing was past due at R0: re-check before deploying.                                                |
| Files bucket wiring (B2)                     | Not started | Set STORAGE_DRIVER=s3 + bucket variables on the API service; verify PUT/GET against the real bucket (`docs/attachments.md` §4)                                                     |
| Backup cron service (D3)                     | Not started | Needs OD-7. Same build as the API + PostgreSQL 18 client; `node apps/api/dist/backup.js run` at `0 23 * * *` UTC; first run + restore drill against the real bucket in I4          |
| Backup before migrations                     | Not started | The production deploy runs `backup.js run` + `verify` before `prisma migrate deploy` (§18.2)                                                                                       |
| Database roles `migrator` / `app` on Railway | Not started | T-06 verified feasible in R0                                                                                                                                                       |
| Production migrations                        | Not started | Backup + checksum before each migration (§18.2)                                                                                                                                    |
| Vercel web (Hobby)                           | Not started | Project `naqsh`, no Git link. Set protection to Preview only (readiness §8)                                                                                                        |
| n8n on Railway                               | Not started | R0 found **no** n8n service in the Railway project. §18.1 plans a separate n8n service with its own logical database; creating it is a billable resource and needs owner approval. |
| First admin                                  | Not started | `create-first-admin` command (F3)                                                                                                                                                  |

## 3. Owner decisions needed (consolidated)

| #    | Decision                                                                                                                                                                                                                 | Blocks                             | Source                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------ |
| OD-1 | **A4**: does a corrected Budget Flag rebuild an active approval chain?                                                                                                                                                   | C1 (and C2, AG2, AG3, I1 after it) | F5 record; owner deferred to C1      |
| OD-2 | **T-05**: confirm upload behaviour on Vercel Hobby (same-origin rewrite vs the upload-token fallback of §14.4) after the real cross-browser test                                                                         | B2 production acceptance           | §14.4, §23.5 F3                      |
| OD-3 | Auth rate-limit numbers (defaults: 10 per email / 30 per client per 15 min) and link lifetimes (invitation 72 h, reset 60 min)                                                                                           | Nothing (defaults in place)        | §14.2, §16.3 has no values           |
| OD-4 | Approve creating the n8n service (and its logical database) on Railway Hobby                                                                                                                                             | N1 live workflows                  | §18.1, cost approval rule            |
| OD-5 | Sensitive-role **revocation** policy: who may remove FINANCE_MANAGER, CEO, DEPUTY_CEO, SENIOR_MANAGEMENT, AUDITOR or ADMIN, and with what approval. Until decided, disabling the user is the only way to end that access | Production use of A1               | `docs/domain-contracts.md` §4 item 5 |
| OD-6 | Retention review: which role reviews records eligible for disposal and sets the legal hold, and who approves (endpoints and screen wait for this; disposal stays disabled until EX-11 anyway)                            | D3 review screen                   | docs/domain-contracts.md §4 item 4   |
| OD-7 | Approve creating the backup **cron service** on Railway Hobby (daily, a few minutes of compute)                                                                                                                          | Production backups (D-44)          | §19.1, cost approval rule            |

## 4. External inputs (EX register, `docs/readiness.md` §13)

| #     | Input                                   | Needed by                             | Status       |
| ----- | --------------------------------------- | ------------------------------------- | ------------ |
| EX-01 | VAT-inclusive thresholds confirmed      | I4                                    | Not provided |
| EX-02 | Operational rules approved              | I4                                    | Not provided |
| EX-03 | Role holder names                       | I4                                    | Not provided |
| EX-04 | Deputy CEO appointment document         | First Deputy delegation               | Not provided |
| EX-05 | Departments list                        | I4                                    | Not provided |
| EX-06 | Projects and managers list              | I4                                    | Not provided |
| EX-07 | Expected volumes                        | I3                                    | Not provided |
| EX-08 | Company email domain + DNS for Resend   | I4 (and email to non-owner addresses) | Pending      |
| EX-10 | Original Excel file                     | D2                                    | Confirmed    |
| EX-11 | Legal opinion on retention and disposal | Enabling disposal                     | Not provided |
| EX-12 | Legal review of WhatsApp excerpts       | D2 production evidence                | Not provided |
| EX-13 | AI provider terms review                | I5                                    | Not provided |
| EX-18 | Monthly AI cost cap                     | I5                                    | Not provided |

## 5. Change log

| Date       | Change                                                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-16 | Tracker created with F3. F3 implemented (`docs/auth.md`); CI gains the API build step.                                                                      |
| 2026-11-16 | F3 merged (#8, `4355c9f`). A1 implemented (`docs/users-governance.md`).                                                                                     |
| 2026-11-17 | A1 merged (#9, `a53d165`). A2 implemented (`docs/projects-suppliers.md`).                                                                                   |
| 2026-11-17 | A2 merged (#10, `4cd7d5a`). B1 implemented (`docs/purchase-requests.md`); recovered after an unexpected shutdown.                                           |
| 2026-11-17 | B1 merged (#11, `0964096`). B2 implemented (`docs/attachments.md`).                                                                                         |
| 2026-11-17 | B2 merged (#12, `d2eae19`). D1 implemented (`docs/audit-viewer.md`); new event `audit.daily_pin`.                                                           |
| 2026-11-17 | D1 merged (#13, `fb919ca`). D3 implemented (`docs/backup-restore.md`, `docs/runbooks/restore.md`); setting CFG-12.record_retention_years; OD-6, OD-7 added. |
| 2026-11-17 | D3 merged (#14, `1a937e6`). E2 implemented (`docs/reports.md`); Admin operational view hides amounts.                                                       |
| 2026-11-17 | E2 merged (#15, `299b8bf`). Checkpoint: Group 2 complete except C1/C2 (OD-1) and D2.                                                                        |
