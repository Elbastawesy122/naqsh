# D1: Audit Viewer, Integrity & Export (verification record)

| Item   | Value                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------- |
| Spec   | `Procurement-System-Analysis-Updated.md` §23.6 (D1), §11.1–§11.5; D-37, ND-25, ND-26; scenario 18 |
| Branch | `phase/d1-audit`                                                                                  |
| Rule   | Verified facts only. No secrets.                                                                  |

## 1. Scope delivered

| Spec item          | Where                                | Notes                                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Query with filters | `GET /api/audit-logs`                | `audit.read` (Senior Management, Admin, Auditor). Filters: entity type/id, actor, time range; oldest first with a `seq` cursor (`AuditLogPage`, new contract). Entries carry ids only (ND-26).                                                                                                                |
| Read screen        | `/audit`                             | Filters, table, "load more"; verify and export buttons for the Auditor.                                                                                                                                                                                                                                       |
| Chain verification | `POST /api/audit-logs/verify`        | Auditor. F2 `verifyAuditChain` over the whole log; the verification itself is audited (`audit.chain_verified`, §11.1).                                                                                                                                                                                        |
| Daily pin          | job `audit.daily-pin` (hourly check) | Writes `audit.daily_pin` (new event: date, last seq, last hash, chain validity) once per Riyadh day for the Auditor and Senior Management; `urgent` when the chain is broken. WF-03 (N2) emails it.                                                                                                           |
| Protected export   | `POST /api/audit-logs/export`        | Auditor + step-up (catalog). CSV (UTF-8 BOM, RFC 4180, formula cells neutralised) and a manifest: exporter, time, seq range, row count, SHA-256 of the CSV bytes. At most 100,000 entries per export. Audited (`audit.exported` with the manifest and reason). Response contract `AuditExportResponse` (new). |
| Auditor read-only  | catalog test + HTTP test             | Scenario 18 below.                                                                                                                                                                                                                                                                                            |

Contract changes (F1 catalog, regenerated docs): event `audit.daily_pin`; responses `AuditLogPage` and `AuditExportResponse` (the CSV needs a carrier besides the manifest).

## 2. Acceptance criteria (§23.6 D1)

| Criterion                                | Result   | Evidence (`apps/api/src/modules/audit/__tests__/`)                                                                                                                                                                    |
| ---------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Detects a modified entry in a test copy  | **Pass** | `audit.db.test.ts`: an entry edited with the trigger disabled → `valid: false`, `firstInvalidSeq` = that entry; the daily pin turns `urgent`                                                                          |
| The export is recorded                   | **Pass** | `audit.exported` entry carries the manifest checksum, row count and reason; checksum recomputed in the test                                                                                                           |
| Scenario 18: the Auditor changes nothing | **Pass** | `audit-unit.test.ts`: across the whole API catalog the Auditor reaches only audit verify/export and §8.2's append-only legacy review notes; HTTP writes to projects, suppliers, requests, departments, settings → 403 |

## 3. Verification (local)

`lint`, `typecheck` (contracts, api, web), contracts tests (140), D1 unit tests (3): **Pass**. `test:db` D1 suite: **5 passed**. Web build and Playwright: run in CI.
