# E2: Reports & Executive Dashboard (verification record)

| Item   | Value                                                                                       |
| ------ | ------------------------------------------------------------------------------------------- |
| Spec   | `Procurement-System-Analysis-Updated.md` §23.6 (E2), §8.2 (reports rows); D-21, D-57, ND-38 |
| Branch | `phase/e2-reports`                                                                          |
| Rule   | Verified facts only. No secrets.                                                            |

## 1. Scope delivered

| Spec item                          | Where                                        | Notes                                                                                                                                                                 |
| ---------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| By status and project, totals      | `GET /api/reports/summary`                   | Submitted requests only (drafts are private), created in the optional window, within `reports.read` scope: PM its projects; Finance, CEO, Deputy, SM, Auditor all.    |
| Admin "operational" view           | same                                         | §8.2 gives Admin operational reports: counts and timings with amounts hidden (`amountsHidden: true`, amounts `0.00`). Interpretation recorded here; owner may refine. |
| Approval time                      | `averageApprovalHours`                       | Closed APPROVED cycles, start → close.                                                                                                                                |
| Overdue                            | `overdueSteps`                               | PENDING steps past CFG-04 business days (F5 calendar, holidays included).                                                                                             |
| Budget overruns, exceptions        | `budgetExceededCount`, `quoteExceptionCount` |                                                                                                                                                                       |
| Multi-step indicator (D-21, ND-38) | `multiStepSamePersonCount`                   | Approved cycles where one person decided two or more steps.                                                                                                           |
| Approver performance               | `GET /api/reports/approver-performance`      | Finance Manager and Senior Management only (D-57): decisions, approvals, rejections, average decision hours per approver. New contract `ApproverPerformanceResponse`. |
| CSV where allowed                  | `format=csv`                                 | Summary and performance, same readers and scope; formula cells neutralised. The dashboard has no export.                                                              |
| Executive dashboard                | `GET /api/reports/executive-dashboard`       | Same aggregate over all projects for Finance, CEO, Deputy CEO, Senior Management; no personal data.                                                                   |
| Period summary function            | `periodSummary` (module export)              | For WF-02's period reports through N2's integration endpoint.                                                                                                         |
| Historical data kept apart         | —                                            | Legacy requests live in their own tables and are never counted here (§20.1).                                                                                          |
| Screen                             | `/reports`                                   | Date filter, metrics, status table, CSV links, approver performance, dashboard for executives without `reports.read`.                                                 |

Out of scope: sending reports (N2), narratives (AG4).

## 2. Acceptance criteria (§23.6 E2)

| Criterion                                      | Result   | Evidence (`apps/api/src/modules/reports/__tests__/reports.db.test.ts`)                                        |
| ---------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| Figures match hand-computed values (fixed set) | **Pass** | Four requests across two projects; every figure asserted against the values written in the test header        |
| The dashboard holds no personal data           | **Pass** | Response contains no user id, name or email                                                                   |
| The scope is respected                         | **Pass** | PM sees its project only; Admin counts without amounts; requesters 403; performance limited to Finance and SM |

## 3. Verification (local)

`lint`, `typecheck` (contracts, api, web), contracts tests (140): **Pass**. `test:db` E2 suite: **5 passed**. Web build and Playwright: run in CI.
