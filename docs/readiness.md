# Naqsh — R0 Readiness Gate Report

| Item | Value |
|---|---|
| Reference | `Procurement-System-Analysis-Updated.md` §23.4 (R0), D-44, D-50, D-52, T-01/02/03/06/16, ND-21/23/24/32/33, §25 |
| Last updated | 2026-11-14 (R0 final execution, under the owner's "Final R0 Execution Authorization") |
| Status | **R0 complete (owner sign-off pending), with two accepted open items.** All authorized infrastructure exists and is verified. Open: (1) the Railway invoice is past due; the owner pays it. (2) External inputs are still outstanding, but none of them is needed by R0 or F0. See §14. |
| Rule | This file holds verified facts only. Anything not verified is marked as such. **It contains no secrets**: no passwords, tokens, keys, credentials or connection strings. |

Status legend: `Verified` · `Not Verified` · `Unavailable` · `Pending (owner)` · `Not Applicable` · `Approved`

---

## 1. Platform projects (reused, not recreated)

| Platform | Resource | URL / identifier | Status |
|---|---|---|---|
| GitHub | `Elbastawesy122/naqsh`: **PRIVATE**, empty (no commits, no default branch). Re-checked 2026-11-14. | https://github.com/Elbastawesy122/naqsh | Verified |
| Vercel | Project `naqsh`, team `elbastawesys-projects`, **Hobby (Free)**. No Git connection, no deployments, 0 env vars. | https://vercel.com/elbastawesys-projects/naqsh (`prj_7BAYnVWi3V7JMdVUc7aQUzaLBFup`) | Verified (Phase 1). Untouched in this execution. |
| Railway | Project `naqsh`, workspace "Ahmed Elbastawesy's Projects", environment `production` (`958f2f7b-64d1-4304-8852-4b0c059f250f`) | https://railway.com/project/b1725561-8e02-445b-b49f-d29f33788200 | Verified |
| Resend | Team `elbastawesy122`, **Free** plan, no domains | https://resend.com | Verified (Phase 1). Nothing created. |

None of these projects was connected to another: GitHub is not linked to Vercel or Railway. No deployment pipeline, application code, migration or backup automation was created.

## 2. Railway account, plan and billing

| Check | Finding | Status |
|---|---|---|
| Workspace | "Ahmed Elbastawesy's Projects" | Verified |
| Plan | **Hobby**: $5/month fee, $5 usage included. Limits: up to 8 GB RAM and 8 vCPU per service, 5 GB per volume. | Verified |
| Subscription | **Past due.** Invoice of $13.63 dated 2026-11-13 failed with insufficient funds. Every dashboard page shows "Your subscription is past due… to avoid service disruption." | Verified. **Pending (owner): will pay.** |
| Effect on resource creation | **No block.** Postgres and both buckets were created and deployed normally. | Verified |
| Risk | Railway may restrict or disconnect services while the invoice is unpaid. That would include the new Naqsh Postgres. | Open risk until paid |
| Actions not taken | No payment attempted. No payment method added or changed. No plan change, no purchase. | Confirmed |

## 3. Region (T-01): **US West (California)**, Approved

| Resource | Region shown in UI | Internal region code | Changeable later? |
|---|---|---|---|
| `Postgres` service and `postgres-volume` | US West | `sfo` (service and volume) | Service: yes (migrates the volume). Volume follows the service. |
| Bucket `files` | US West (California, USA) | `sjc` | **No** (Railway: "cannot be changed after it was created") |
| Bucket `backups` | US West (California, USA) | `sjc` | **No** |

`sfo` and `sjc` are two internal codes for the same California region; buckets are served by a separate storage backend that uses its own codes. In both cases "US West (California)" was the only US West option offered, and it matches the existing workloads (D-52). The workspace's preferred region setting was left unchanged ("Select…"), because it isn't needed.

## 4. PostgreSQL service

### 4.1 Configuration

| Item | Value | Status |
|---|---|---|
| Service | `Postgres` (`83284f7b-66bf-47cb-b666-e1e4aa9a26be`) in `naqsh` / `production`. Created 2026-11-14 01:41 UTC from Railway's PostgreSQL database option. | Verified |
| Image | `ghcr.io/railwayapp-templates/postgres-ssl:18` | Verified |
| Version | **PostgreSQL 18.6** (Debian 18.6-1.pgdg13+2, x86_64, 64-bit) | Verified |
| Deployment | `SUCCESS`, status Online, 1 replica, restart policy ON_FAILURE (max 10) | Verified |
| Volume | `postgres-volume`, mounted at `/var/lib/postgresql/data`. Size limit **5,000 MB** (the Hobby maximum; billing is on actual usage, not on the limit). Used: ≈ 0 MB volume; database 7.7 MB at creation. | Verified |
| Networking | **Private network only.** No TCP proxy and no public domain exist. | Verified |
| SSL | `ssl = on` | Verified |
| Encoding / collation | UTF8 / `en_US.utf8` | Verified |
| `max_connections` / `shared_buffers` | 100 / 128 MB | Verified |
| Resource limits | Railway defaults (not raised) | Verified |
| Roles | Only the template's `postgres` superuser (`rolsuper = true`, `rolcreaterole = true`) exists, plus the built-in `pg_*` roles | Verified |
| Application tables / migrations | **None.** 0 user tables. | Verified |
| Railway native "Backups" tab | Exists in the UI. **Not configured.** D-44 says backups are taken by the D3 job. | Not Applicable (R0) |
| Credentials | Held only as Railway service variables (`DATABASE_URL`, `PG*`, `POSTGRES_*`). Variable **names** were checked; the values were never printed, copied or stored. | Verified |

### 4.2 Connectivity

I verified connectivity through the Railway dashboard's Database → Data query console, which reaches the database internally. I did **not** enable a public TCP proxy and did **not** expose credentials to verify it. `SELECT version()` and the catalog queries all returned results.

A local connection from the developer machine (for example, for F0 migrations) would need either a temporarily enabled TCP proxy or the Railway CLI. That is a decision for the phase that needs it; nothing was enabled now.

### 4.3 T-06: separate non-superuser application role. **Verified: feasible**

I ran a probe as a single `DO` block that raises an exception on purpose at the end, so PostgreSQL **rolled back all of it**. The probe:

1. Created role `naqsh_r0_probe` with `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`. Result: created, with `rolsuper = f`.
2. Created a probe table, revoked all privileges from PUBLIC, and granted only `SELECT` to the probe role.
3. Ran `SET LOCAL ROLE naqsh_r0_probe`. As that role, `SELECT` succeeded (`probe_select_ok = t`) and `UPDATE` failed with `insufficient_privilege` (`probe_update_denied = t`).

Result line from the database: `R0PROBE role_created_superuser=f pg_trgm_similarity=0.88461536 probe_select_ok=t probe_update_denied=t (all rolled back)`

A follow-up check confirmed that nothing remained: `naqsh_r0_probe` roles 0, `pg_trgm` installations 0, probe table 0, user tables 0.

**Conclusion:** the connection role can create non-superuser roles, and PostgreSQL enforces their privileges. The design's separate `migrator` / `app` roles (T-06) are feasible on this instance. Creating the real roles, and choosing between `LOGIN` with a password or another mechanism, belongs to its roadmap phase. The T-06 fallback is **not needed**.

### 4.4 T-16: `pg_trgm`. **Verified: available and works**

| Check | Result |
|---|---|
| `pg_available_extensions` | `pg_trgm` default version **1.6** |
| `CREATE EXTENSION pg_trgm` (inside the rolled-back probe) | Succeeded |
| `similarity('purchase request cement','purchase requests cement')` | 0.8846 |
| Left installed? | **No.** Rolled back. Enabling it permanently is part of the schema migration in its phase. |

**Conclusion:** T-16 passes. The ND-33 fallback (Jaccard similarity in the Backend) is **not needed**. Trigram behaviour on Arabic text was not tested; test it with real data in the phase that implements duplicate detection.

### 4.5 Plan and configuration limitations relevant to Postgres

- The volume is capped at 5 GB on Hobby. Monitor usage; this is enough for MVP.
- The service runs one replica on a single volume, with no high-availability guarantee on Hobby. D-44 daily `pg_dump` is the recovery mechanism.
- The past-due invoice could lead to disconnection (§2).

## 5. Storage buckets (T-02, T-03, D-44, D-51)

| Item | `files` | `backups` |
|---|---|---|
| Railway bucket ID | `de38e812-a7ed-4751-950a-f3ea17fbbaf2` | `fab7c8b9-082f-4762-9b15-eda4cc1b81ec` |
| Display name | `files` | `backups` |
| Storage bucket name (S3) | `files-sqqseog6mwfqe42z349` | `backups-jnocucgm3jrsvr2fi` |
| Region | US West (California), code `sjc` | US West (California), code `sjc` |
| S3 endpoint | `https://t3.storageapi.dev`, region value `auto` | same |
| State | Deployed, empty | Deployed, empty |
| Credentials | Per bucket, shown only in the Railway dashboard. **Not copied, stored or attached to any service.** | same |

### 5.1 Privacy verification: **Verified private (both)**

These are anonymous, unsigned HTTP requests from the developer machine, run 2026-11-14:

| Request (no credentials) | `files` | `backups` |
|---|---|---|
| GET bucket (path style) | 403 `AccessDenied` | 403 `AccessDenied` |
| GET `?list-type=2` (list objects) | 403 `AccessDenied` | 403 `AccessDenied` |
| GET virtual-host style (`<bucket>.t3.storageapi.dev/`) | 403 `AccessDenied` | 403 `AccessDenied` |
| GET object key | 403 `AccessDenied` | 403 `AccessDenied` |
| PUT object (anonymous write) | 403 `AccessDenied` | 403 `AccessDenied` |

No object was written, because every anonymous write was refused. These results match the Railway docs: buckets are always private, and public buckets aren't supported.

### 5.2 Capabilities (from Railway docs, read 2026-11-14, unchanged)

| Item | Finding | Effect |
|---|---|---|
| Lifecycle rules (T-02) | **Not supported** | ND-24 fallback: the D3 backup job deletes backups older than 30 days |
| Versioning / object lock | Not supported | ND-23 fallback |
| Networking | Public S3 endpoint plus credentials only, not reachable on the private network | Traffic is TLS and authenticated. No conflict with 12.1. |
| Scoped (read-only / no-delete) keys | Not documented | "Backend never deletes" is enforced in the application (accepted under ND-23) |

### 5.3 D-44 backup decision (approved, not reopened)

Daily PostgreSQL `pg_dump` goes to the separate `backups` bucket, with **30-day retention** and **SHA-256 checksums** for integrity. Because buckets have no lifecycle rules, the designated **D3** backup job deletes expired dumps. **Nothing has been automated yet; this belongs to D3.**

## 6. Costs

Railway Hobby unit prices (from the usage page): RAM $0.000231/GB-minute (≈ $10/GB-month), CPU $0.000463/vCPU-minute (≈ $20/vCPU-month), volume $0.000003/GB-minute (≈ $0.15/GB-month), egress $0.05/GB. Buckets cost $0.015/GB-month (docs), with free bucket egress and free S3 operations.

Railway showed **no cost estimate in the create dialogs** for the database or the buckets. Estimates below are mine.

| Item | Actual (from the Railway usage page, 2026-11-14, billing cycle Nov 13 – Dec 13) | Estimate |
|---|---|---|
| Project `naqsh` so far | **$0.0002** | — |
| PostgreSQL (idle or light use) | — | ≈ **$1–6/month**, mostly RAM. Refine after about 7 days of metrics. |
| Bucket `files` | $0 (empty) | ≈ $0.02–0.05/month at first |
| Bucket `backups` | $0 (empty) | ≈ $0.05–0.50/month once D3 runs |
| Whole workspace, current cycle | Usage $0.12; **estimated bill $4.74** as displayed | Usage beyond the included $5 is billed on top |
| Vercel / Resend / GitHub | $0 (Hobby / Free / Free) | $0 |

The past-due **$13.63** invoice for the previous cycle is separate from these figures.

## 7. GitHub Free workflow: **Approved by owner (temporary operational workaround)**

The account is on GitHub Free and the repo is private, so rulesets and branch protection are unavailable (API: "Upgrade to GitHub Pro or make this repository public", HTTP 403). The approved workflow:

1. Never commit directly to `main`.
2. All changes go through Pull Requests.
3. Merge only after CI passes.
4. A **local pre-push hook** blocks accidental pushes to `main`. It will be added when the repo is initialized, in F0.
5. Production deployment uses a **manually triggered workflow** (`workflow_dispatch`) run by the owner, instead of GitHub Environment approval.

**Limitations (stated plainly):**

- `main` is **not** technically protected by GitHub. The pre-push hook is local only, can be bypassed (for example with `--no-verify`), and is not enforced on the server.
- From GitHub's documentation (not tested by API): on Free, environments, including environment secrets and required reviewers, are unavailable for private repositories. F0's "GitHub Environment `production` with manual approval" becomes the manual workflow above. Deployment secrets would then be repository-level Actions secrets. F0 should confirm this.
- The repo stays private. GitHub Pro will not be purchased.

## 8. Vercel: **Hobby only (strict owner requirement)**

| Item | Finding / decision |
|---|---|
| Plan | Hobby (Free). **No upgrade to Pro, no paid plan, ever.** Configuration is adapted to Hobby limits. |
| **F4 issue: Deployment Protection** | The new project has `ssoProtection = all_except_custom_domains`. With no custom domain (D-50), this would put the **production `*.vercel.app` URL** behind a Vercel login too. **In F4**, set protection to **preview deployments only**, so the intended production URL stays reachable (D-50, ND-32). Not changed now. |
| Hobby request-body limit vs 5 MB uploads | Covered by the approved 14.4 fallback (upload token, direct to Railway). Confirm in F3 (T-05). |
| Hobby terms (non-commercial use) | Recorded as an accepted owner constraint |
| Anything not achievable on Hobby | None identified so far. Any later limitation must be documented with a Hobby-compatible alternative. Do not upgrade. |

## 9. Resend and EX-08

| Item | Status |
|---|---|
| Access | Verified. Team `elbastawesy122`, **Free** plan (3,000 emails/month, $0). |
| Domain | **None.** The company domain is not available yet, so **EX-08 is pending.** |
| Approved fallback ND-21 | Use Resend **test addresses** for testing. Use **internal notifications** for everything else until the company domain is provided and verified. |
| Actions | No domain purchased, no upgrade, no resources created |

## 10. EX-10: confirmed Excel source

| Item | Value |
|---|---|
| Confirmed path | `D:\Procurement-Challenge\طلبات_الشراء.xlsx` |
| Note on the name | The owner's message shows the name as `ءارشلا_طلبات.xlsx`, which is how a right-to-left display renders the same Arabic name. The directory has **one** `.xlsx` file, and it is this one. |
| File fingerprint (to detect later changes) | 28,349 bytes, modified 2026-10-31 17:00. SHA-256 `2785557793e56f85291a4d12f5af17355b4fe5326b7d94d1b27a8ad354b46384` |
| Handling | Not modified, renamed, copied into the repo or opened for content. Only its metadata and hash were read. |
| Scope | This confirmation identifies the file only. It does **not** authorize implementation or data migration (D2). |

Unrelated legacy material (`النظام_السابق.zip`, `procurement-system/`) was not accessed.

## 11. Local environment and Docker: **Docker Desktop excluded by owner**

| Tool | Status |
|---|---|
| Node.js 24.16.0, npm 11.13.0, Corepack 0.35.0, Git 2.56.1, gh 2.103.3 | Available |
| pnpm | Not installed. **Required.** Set up when preparing F0 (Corepack), not in R0. |
| Docker Desktop | **Not working, and explicitly excluded.** It must not be started, repaired, installed or configured. It does not block R0. |
| Railway CLI, Vercel CLI, psql | Not installed (optional) |

### 11.1 Roadmap steps that depend on Docker

| Where | Requirement | Depends on local Docker? |
|---|---|---|
| **F0** scope (§23, F0) | "Local Docker Compose (Postgres and n8n)" | **Yes** |
| **F0** acceptance criteria | "`docker compose up` starts Postgres and n8n" | **Yes**: cannot be met locally as written |
| §20 testing, Workflow row | "n8n in Docker locally" plus Resend test addresses | Yes (later phases) |
| §21 CI per PR | Integration tests with a temporary Postgres | **No**: runs on GitHub-hosted Linux runners, which have Docker |
| §21 API deployment | "Railway (default URL), Docker image" | **No**: Railway builds the image on its own servers |

### 11.2 Proposed alternatives (owner decision needed before F0; nothing changed)

- **Option A (recommended):** keep `docker-compose.yml` exactly as specified, and verify the `docker compose up` acceptance criterion in **CI** on GitHub's Ubuntu runner (a job that brings up Postgres and n8n and runs health checks). For local development without Docker:
  - a native PostgreSQL 18 install for Windows, matching production's major version 18;
  - n8n through Node (`npx n8n`), pinned to the same version as the Compose file.
- **Option B:** keep the acceptance criterion local, and defer it until Docker Desktop works or a Docker-free engine such as Podman is approved.
- Option A changes **where** the criterion is verified, not the architecture. It still needs the owner's explicit approval, because it changes how an F0 acceptance criterion is checked.

## 12. R0 requirements matrix

| R0 requirement (§23.4) | Status | Evidence |
|---|---|---|
| T-01: region | **Verified: US West (California)** | §3 |
| EX-09: Railway / Vercel / GitHub / Resend access | Verified | §1 |
| Create `files` bucket (private, in-region) | **Verified** | §5 |
| Create `backups` bucket (private, in-region) | **Verified** | §5 |
| T-02: lifecycle | Verified: not supported. ND-24 fallback in D3. | §5.2 |
| T-03: buckets private and in-region | **Verified** (anonymous requests got 403) | §5.1 |
| Persistent PostgreSQL | **Verified**: 18.6, private, 5 GB volume limit | §4.1 |
| T-06: non-superuser app role | **Verified: feasible** | §4.3 |
| T-16: `pg_trgm` | **Verified: available (1.6), works** | §4.4 |
| GitHub workflow under Free | **Approved** (workaround, limits documented) | §7 |
| Vercel Hobby constraint and F4 protection issue | Recorded | §8 |
| Resend / EX-08 | Recorded. EX-08 pending; ND-21 fallback applies. | §9 |
| EX-10 source | **Confirmed by owner** and recorded | §10 |
| Docker | Excluded. F0 dependency documented. | §11 |
| External inputs recorded | Verified | §13 |
| No code, migrations, pipelines or automation in R0 | Respected | — |

## 13. External inputs (EX-01 … EX-18)

| # | Input | Needed by | Status |
|---|---|---|---|
| EX-01 | Finance Manager confirms VAT-inclusive thresholds | I4 | Not provided |
| EX-02 | Formal approval of operational rules | I4 | Not provided |
| EX-03 | Role holder names | I4 | Not provided |
| EX-04 | Deputy CEO appointment document | First Deputy delegation | Not provided |
| EX-05 | Departments list | I4 | Not provided |
| EX-06 | Projects and managers list | I4 | Not provided |
| EX-07 | Expected volumes | I3 | Not provided |
| EX-08 | Company email domain plus DNS access for Resend | I4 | **Pending**: no company domain yet. ND-21 fallback in effect. |
| EX-09 | Platform access | R0 | **Verified** |
| EX-10 | Original Excel file and columns | D2 | **File confirmed** (§10). Column review belongs to D2. |
| EX-11 | Legal opinion: retention, disposal, data-subject rights | Before disposal is enabled | Not provided |
| EX-12 | Legal review of WhatsApp excerpts | D2 (production) | Not provided |
| EX-13 | AI provider terms review | I5 (Release 2) | Not provided |
| EX-14 | October delegation documents and WhatsApp identities | Historical review | Not provided |
| EX-15 | Historical dates and earlier policy | Historical review | Not provided |
| EX-16 | Acceptance of electronic delegation | I4 (non-blocking) | Not provided |
| EX-17 | Legacy system status and secret rotation | Out of scope, immediately | Not provided |
| EX-18 | Monthly AI cost cap | I5 (Release 2) | Not provided |

"Not provided" means not given to the developer yet. None of these inputs is needed by R0 or F0.

## 14. Remaining R0 blockers and unverified items

**Blockers to R0 itself: none.** All authorized R0 work is done and verified.

Open items, owner actions and risks:

1. **Railway past-due invoice ($13.63).** The owner pays it. Until then, services may be restricted or disconnected.
2. **Docker exclusion versus the F0 acceptance criterion** `docker compose up`. Choose Option A or B (§11.2) before F0.
3. **pnpm setup.** Do it when preparing F0.
4. **Not verified in R0, deferred to their phases:**
   - local connectivity from the developer machine (needs a TCP proxy or the Railway CLI);
   - trigram behaviour on Arabic text;
   - GitHub Environments availability on Free private repos (docs only);
   - Vercel upload body limit (T-05, F3);
   - actual Postgres monthly cost (observe about 7 days).
5. External inputs listed in §13 remain open for their later phases.

**F0 has not started.** Its start requires the owner's explicit authorization.

---

**Post-R0 note (2026-11-14):** This R0 record is historical and left unchanged. F0 was later authorized and implemented with Option A (§11.2): Compose is verified in CI, and local development uses native PostgreSQL 18.6 and n8n through Node. pnpm 12.17.0 is set up through Corepack, and the pre-push hook is in place. Results are in [`engineering-baseline.md`](engineering-baseline.md).
