| Latest successful checks | CI responsive check (new workflow responsive.yml) 150/150 page×viewport + 6 interactions; all CI jobs green; prod public pages 18/18 || Branch | `main` at `e3995e2` (+ docs) || Current phase / task | Production live as a demo. Next: D2 web screen; AI1; C1/C2 wait for OD-1 || Last verified completed | Responsive UI repair (#31, e3995e2): 25 pages × 320–1366 px, 0 issues in CI (from 92); web deployed and public pages verified in production 2026-11-18 || n8n workflows | WF-01..04 **active**, identical to source; 2026-11-17 incident and evidence in `docs/notifications-integration.md` §9 || Latest successful checks | Prod: WF-01 E2E (supplier.pending_approval → claim → Resend → SENT), retry with WF-01 down, webhook/API auth, WF-03 run, 20 sign-ins at 118–122 MB || Branch | `main` at `b314ad6` (+ docs) || Current phase / task | Responsive UI repair across all screens (owner request 2026-11-17, after n8n recovery) || Last verified completed | n8n recovery (#28, #29): WF-01 recipient-less events acknowledged; API memory fixed (heap 128 MB + glibc arena limits); prod E2E verified 2026-11-17 |# Naqsh execution tracker

The single place that shows where the roadmap stands. Source of truth for phases, dependencies and acceptance criteria: `Procurement-System-Analysis-Updated.md` §23. Update this file in every phase PR.

Status legend: **Done** (merged, CI green) · **In PR** · **Next** · **Ready** (dependencies met) · **Waiting** (dependencies not met) · **Blocked** (owner decision or external input needed)

Columns: _Impl_ = implemented, _Local_ = tested locally, _CI_ = verified in CI, _Deployed_ / _Prod_ = deployed / verified in production.

## 0. Resume checkpoint

Read this first after an interruption. Updated at every milestone.

| Item                     | Value                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Last verified completed  | D2 backend (#24, `615c28d`); demo signup (#26); T-05 fallback (#23); all CI green; production deployed 2026-11-17                            |
| Current phase / task     | Production live as a **demo** (owner decision): open signup, banner. Next: D2 web screen; AI1; C1/C2 wait for OD-1                           |
| Branch                   | `main` at `615c28d`                                                                                                                          |
| Uncommitted changes      | None                                                                                                                                         |
| Latest successful checks | signup journey DB 12/12 (all 8 roles); legacy DB 8/8 + normalize 17/17; attachments 14/14; notifications 25/25; live n8n tests; prod probes  |
| Outstanding failures     | None in CI. Locally, a DB suite occasionally fails at setup under memory pressure and passes on rerun.                                       |
| Deployment               | **Live**: web https://naqsh-sand.vercel.app, API https://naqsh-api-production.up.railway.app (0.1 vCPU / 300 MB cap)                         |
| n8n workflows            | WF-01..04 **active** in the owner's n8n (`docs/notifications-integration.md` §9); email limited to the Resend owner inbox until EX-08        |
| Next exact action        | D2 web screen (`/legacy`); AI1 foundation (disabled until EX-13/EX-18); owner: cross-browser T-05 check and live signup journey              |
| Local machine notes      | Native PG via `pnpm dev:postgres start`; DB tests through a node wrapper that loads `.env` without printing it; run heavy jobs one at a time |

## 1. Phases

| ID  | Phase                                 | Depends on        | Status       | PR     | Impl | Local | CI  | Deployed | Prod | Notes                                                                                                                                                          |
| --- | ------------------------------------- | ----------------- | ------------ | ------ | ---- | ----- | --- | -------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R0  | Readiness Gate                        | —                 | Done         | —      | n/a  | n/a   | n/a | n/a      | n/a  | `docs/readiness.md`                                                                                                                                            |
| F0  | Repository & Engineering Baseline     | R0                | Done         | #1     | ✔    | ✔     | ✔   | —        | —    | `docs/engineering-baseline.md`                                                                                                                                 |
| F1  | Domain Model & Shared Contracts       | F0                | Done         | #2     | ✔    | ✔     | ✔   | —        | —    | `docs/domain-contracts.md`                                                                                                                                     |
| F2  | Backend Core                          | F1                | Done         | #4, #7 | ✔    | ✔     | ✔   | —        | —    | `docs/backend-core.md`                                                                                                                                         |
| F4  | Frontend Foundation                   | F1                | Done         | #5, #6 | ✔    | ✔     | ✔   | —        | —    | Deployment acceptance moved to the Deployment step (owner)                                                                                                     |
| F5  | Business Rules & Policy Engine        | F1                | Done         | #3     | ✔    | ✔     | ✔   | —        | —    | A4 deferred to C1                                                                                                                                              |
| F3  | Authentication & MFA                  | F2, F4            | Done         | #8     | ✔    | ✔     | ✔   | —        | —    | `docs/auth.md`. T-05 needs a deployment                                                                                                                        |
| A1  | Users, Roles & Governance             | F3                | Done         | #9     | ✔    | ✔     | ✔   | —        | —    | `docs/users-governance.md`. Sensitive-role revocation: OD-5                                                                                                    |
| A2  | Projects & Suppliers                  | F3                | Done         | #10    | ✔    | ✔     | ✔   | —        | —    | `docs/projects-suppliers.md`                                                                                                                                   |
| B1  | Purchase Requests & Review Flags      | F3, F5            | Done         | #11    | ✔    | ✔     | ✔   | —        | —    | `docs/purchase-requests.md`                                                                                                                                    |
| B2  | Attachments & File Security           | F3                | Done         | #12    | ✔    | ✔     | ✔   | —        | —    | `docs/attachments.md`. Production upload acceptance needs **T-05**                                                                                             |
| C1  | Approval Workflow                     | F3, F5            | **Blocked**  |        |      |       |     |          |      | Owner decision **A4** must be documented first                                                                                                                 |
| C2  | Delegations                           | C1                | Waiting (C1) |        |      |       |     |          |      |                                                                                                                                                                |
| D1  | Audit Viewer, Integrity & Export      | F3                | Done         | #13    | ✔    | ✔     | ✔   | —        | —    | `docs/audit-viewer.md`. Daily pin event for WF-03 (N2)                                                                                                         |
| D2  | Historical Data Migration             | F3                | In progress  | #24    | ✔    | ✔     | ✔   | —        | —    | Backend merged; real-file dry run reconciles 299 / 8,711,339.82. **Not imported into production: owner declared it a demo (no real data)**. Web screen pending |
| D3  | Backup, Restore & Retention           | F2                | Done         | #14    | ✔    | ✔     | ✔   | —        | —    | `docs/backup-restore.md`. Review screen: OD-6. Cron service: OD-7                                                                                              |
| E2  | Reports & Executive Dashboard         | F3                | Done         | #15    | ✔    | ✔     | ✔   | —        | —    | `docs/reports.md`                                                                                                                                              |
| N1  | n8n Integration & Event Notifications | F2                | Done         | #17    | ✔    | ✔     | ✔   | —        | —    | `docs/notifications-integration.md`; ADR-N1-01                                                                                                                 |
| N2  | Scheduling, Escalation & Monitoring   | N1, F5            | Done         | #18    | ✔    | ✔     | ✔   | —        | —    | `docs/notifications-integration.md` §8; WF-02..04                                                                                                              |
| AI1 | AI Foundation in n8n                  | N1, B2            | Waiting      |        |      |       |     |          |      | Release 2                                                                                                                                                      |
| AI2 | Policy Pack & Evaluation              | AI1               | Waiting      |        |      |       |     |          |      | Release 2                                                                                                                                                      |
| AG1 | Document Intelligence (WF-05)         | AI1, AI2          | Waiting      |        |      |       |     |          |      | Release 2                                                                                                                                                      |
| AG2 | Compliance & Risk Review (WF-06)      | AG1, B1, C1       | Waiting      |        |      |       |     |          |      | Release 3                                                                                                                                                      |
| AG3 | Procurement Assistant (WF-07)         | AI1, AI2, C2      | Waiting      |        |      |       |     |          |      | Release 3                                                                                                                                                      |
| AG4 | Insights & Ops Narratives (WF-08)     | AI1, E2, N2       | Waiting      |        |      |       |     |          |      | Release 4                                                                                                                                                      |
| I1  | Integration & E2E (MVP)               | Group 2 + Group 3 | Waiting      |        |      |       |     |          |      |                                                                                                                                                                |
| I2  | Security & Authorization Review       | I1                | Waiting      |        |      |       |     |          |      |                                                                                                                                                                |
| I3  | Performance & Failure Scenarios       | I1                | Waiting      |        |      |       |     |          |      | EX-07 for volumes (else a documented test value)                                                                                                               |
| I4  | Production Readiness & Handover       | I2, I3            | Waiting      |        |      |       |     |          |      | Real operation needs EX-01…EX-06, EX-08                                                                                                                        |
| I5  | AI Release Gate                       | AG + I4           | Waiting      |        |      |       |     |          |      | Needs EX-13, EX-18 before any AI goes live                                                                                                                     |

## 2. Deployment

| Item                                         | Status          | Notes                                                                                                                                                                                                                  |
| -------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Railway API service                          | Provisioned     | `naqsh-api`, limits 0.1 vCPU / 300 MB (≤ $5/mo worst case), domain naqsh-api-production.up.railway.app; first deploy pending                                                                                           |
| Files bucket wiring (B2)                     | Configured      | STORAGE_* set from the `files` bucket credentials (virtual-host style)                                                                                                                                                 |
| Backup cron service (D3)                     | Replaced (OD-7) | In-process `backup.js run-if-due` every 15 min from the API service; no cron service, $0 extra                                                                                                                         |
| Backup before migrations                     | Implemented     | `release.js` runs `backup.js pre-migration` (dump + verified SHA-256) before `migrate deploy`                                                                                                                          |
| Database roles `migrator` / `app` on Railway | Implemented     | `release.js` creates `naqsh_app`, `naqsh_api`, `naqsh_backup` (read-only)                                                                                                                                              |
| Production migrations                        | Not started     | Backup + checksum before each migration (§18.2)                                                                                                                                                                        |
| Vercel web (Hobby)                           | Configured      | Root apps/web, Node 24.x, protection previews only, production env set; first deploy pending                                                                                                                           |
| n8n on Railway                               | Exists          | Owner's instance in Railway project `friendly-clarity` (Primary, Worker, Redis, 2× Postgres; own DB, not Naqsh's). Different project → no private network: ADR-N1-01. Domain `primary-production-7a6f4.up.railway.app` |
| First admin                                  | Not started     | `create-first-admin` command (F3)                                                                                                                                                                                      |

## 3. Owner decisions needed (consolidated)

| #    | Decision                                                                                                                                                                                                                 | Blocks                             | Source                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------ |
| OD-1 | **A4**: does a corrected Budget Flag rebuild an active approval chain?                                                                                                                                                   | C1 (and C2, AG2, AG3, I1 after it) | F5 record; owner deferred to C1      |
| OD-2 | **Answered by measurement 2026-11-17:** Vercel Hobby refuses proxied bodies ≥ 4.4 MB; §14.4 upload-token fallback implemented (#23). Remaining: owner cross-browser check                                                | B2 production acceptance           | `docs/attachments.md`                |
| OD-3 | Auth rate-limit numbers (defaults: 10 per email / 30 per client per 15 min) and link lifetimes (invitation 72 h, reset 60 min)                                                                                           | Nothing (defaults in place)        | §14.2, §16.3 has no values           |
| OD-4 | ~~Create n8n on Railway~~ **Resolved 2026-11-17:** use the existing instance over public HTTPS + HMAC (ADR-N1-01)                                                                                                        | —                                  | owner, this session                  |
| OD-5 | Sensitive-role **revocation** policy: who may remove FINANCE_MANAGER, CEO, DEPUTY_CEO, SENIOR_MANAGEMENT, AUDITOR or ADMIN, and with what approval. Until decided, disabling the user is the only way to end that access | Production use of A1               | `docs/domain-contracts.md` §4 item 5 |
| OD-6 | Retention review: which role reviews records eligible for disposal and sets the legal hold, and who approves (endpoints and screen wait for this; disposal stays disabled until EX-11 anyway)                            | D3 review screen                   | docs/domain-contracts.md §4 item 4   |
| OD-7 | ~~Backup cron service~~ **Resolved 2026-11-17:** backup runs inside the API service (no extra service, within the $5 cap)                                                                                                | —                                  | `docs/deployment.md` §3              |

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

| Date       | Change                                                                                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-16 | Tracker created with F3. F3 implemented (`docs/auth.md`); CI gains the API build step.                                                                                            |
| 2026-11-16 | F3 merged (#8, `4355c9f`). A1 implemented (`docs/users-governance.md`).                                                                                                           |
| 2026-11-17 | A1 merged (#9, `a53d165`). A2 implemented (`docs/projects-suppliers.md`).                                                                                                         |
| 2026-11-17 | A2 merged (#10, `4cd7d5a`). B1 implemented (`docs/purchase-requests.md`); recovered after an unexpected shutdown.                                                                 |
| 2026-11-17 | B1 merged (#11, `0964096`). B2 implemented (`docs/attachments.md`).                                                                                                               |
| 2026-11-17 | B2 merged (#12, `d2eae19`). D1 implemented (`docs/audit-viewer.md`); new event `audit.daily_pin`.                                                                                 |
| 2026-11-17 | D1 merged (#13, `fb919ca`). D3 implemented (`docs/backup-restore.md`, `docs/runbooks/restore.md`); setting CFG-12.record_retention_years; OD-6, OD-7 added.                       |
| 2026-11-17 | D3 merged (#14, `1a937e6`). E2 implemented (`docs/reports.md`); Admin operational view hides amounts.                                                                             |
| 2026-11-17 | E2 merged (#15, `299b8bf`). Checkpoint: Group 2 complete except C1/C2 (OD-1) and D2.                                                                                              |
| 2026-11-17 | Railway billing verified paid; live n8n found in `friendly-clarity`; OD-4 resolved (ADR-N1-01). N1 implemented; DB sessions pinned to UTC (adapter offset bug).                   |
| 2026-11-17 | n8n recovery: #28 (WF-01 acknowledges recipient-less events; API heap 128 MB), #29 (glibc arena limits after Argon2 sign-ins ratcheted RSS to the 300 MB cap). Prod E2E verified. |
| 2026-11-18 | Responsive UI repair (#31): CI responsive check on a job-local stack; shared fixes (header, tables, select, dialog, drawer, auth heading).                                        |
