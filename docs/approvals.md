# Approvals, delegations and governance decisions (C1, C2, OD-1, OD-5, OD-6)

| Item      | Value                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| Phases    | C1 (approval workflow), C2 (delegations), plus the owner decisions OD-1, OD-5, OD-6 approved 2026-11-18    |
| Spec      | §5.3, §6.1–§6.5, §7.1–§7.5, §8.2, §20.3; D-03, D-05, D-06, D-10, D-12, D-15–D-23, M-02, ND-01–ND-03, ND-39 |
| Migration | `0007_approvals_governance` (additive; see §5)                                                             |
| Rules     | `@naqsh/policy` (F5): chain, authority, delegation validity, transitions. The API only gathers facts       |

## 1. Approval workflow (C1)

| Action                | Endpoint                                  | Who                                  | Notes                                                                                                                                                                                                                       |
| --------------------- | ----------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Submit / resubmit     | `POST /api/requests/{no}/submit`          | Requester                            | §6.3 checks in one transaction: supplier active, project active, items and total > 0, attachments validated, 3 quotations or a complete exception, budget answer. Opens cycle N with a full snapshot and the policy version |
| Decide a step         | `POST /api/approvals/steps/{id}/decision` | Principal or effective delegate      | Step-up MFA, `version` check (409), never the requester, supplier active for approval, reason for rejection, budget acknowledgement where §5.3 requires it, priority in the PM step only                                    |
| Withdraw for editing  | `POST /api/requests/{no}/withdraw`        | Requester                            | Cycle → WITHDRAWN (decisions kept), request → DRAFT, current approvers told                                                                                                                                                 |
| Cancel while pending  | `POST /api/requests/{no}/cancel-pending`  | Requester                            | Cycle → CANCELLED, reason                                                                                                                                                                                                   |
| Cancel after approval | `POST /api/requests/{no}/cancel-approved` | Finance Manager or Senior Management | Step-up, reason; requester and approvers told; approval record kept                                                                                                                                                         |
| Inbox                 | `GET /api/approvals/inbox`                | Anyone                               | Steps the caller may decide now (principal or delegate), priority then oldest                                                                                                                                               |
| Timeline              | `GET /api/requests/{no}/timeline`         | Request readers                      | Every cycle with its steps, decisions, capacity ("بالإنابة") and corrections                                                                                                                                                |

Concurrency: every change locks the request row and checks `version`; two approvers pressing at once
get one success and one 409. A step with nobody eligible stays pending as `NO_ELIGIBLE_APPROVER` and
Senior Management is alerted (never skipped). A suspended supplier blocks approval, not rejection.
**Closed cycles and their steps are frozen by a database trigger** (§7.1).

Notifications: in-app (same transaction) and outbox events through n8n WF-01, which already has the
templates: `request.submitted`, `approval.step_assigned`, `request.approved`, `request.rejected`,
`request.withdrawn`, `request.cancelled`, `request.resubmitted`, `request.blocked`. N2's reminders and
escalation pick up pending steps automatically.

## 2. OD-1: budget-flag correction (approved option B, add-only)

In the PM step the PM confirms or corrects the requester's "exceeds the approved budget" answer
(`budgetExceededCorrection`, with an approval only).

- Correction to **yes** (requester said no): the chain is recomputed with an overrun, and the missing
  FINANCE and/or CEO steps are **added** to the running cycle (`added_by_correction = true`), after the
  existing ones. They are assigned in order as usual.
- Correction to **no** (requester said yes): recorded on the step and in the audit log. **No step is
  removed.** Acknowledgements stay required as for an overrun.
- Audit: `approval.budget_flag_corrected` with from/to and the steps added. The requester (and Finance,
  for a correction to yes) are notified. DB CHECKs: only an approved PM step carries a correction; only
  FINANCE/CEO steps can be marked as added.

## 3. Delegations (C2)

| Action           | Endpoint                                        | Who                                                 |
| ---------------- | ----------------------------------------------- | --------------------------------------------------- |
| Request          | `POST /api/delegations` (multipart + document)  | The delegator, or an Admin on their behalf          |
| Approve / reject | `POST /api/delegations/{id}/approve`, `/reject` | Senior Management, not the delegate (D-15), step-up |
| End early        | `POST /api/delegations/{id}/end`                | The delegator or Senior Management, reason (D-20)   |
| List, document   | `GET /api/delegations`, `/{id}/document`        | Parties; Senior Management and Auditor see all      |
| Delegate lookup  | `GET /api/delegations/candidates`               | Delegation requesters                               |

Checked at request and again at approval: the delegator holds the authority (primary PM of each listed
project, or FINANCE_MANAGER / CEO holder), the duration is within CFG-07, no overlap with an approved
delegation for the same authority (and project), the signed document passes the B2 file checks.
Validity is never stored: it is evaluated at each decision, so ending early or reaching `ends_at`
removes the authority at once. Decisions taken as delegate record `acting_for_user_id`,
`delegation_id`, and an audit entry with actor type `DELEGATE`.

## 4. Governance decisions OD-5 and OD-6

- **OD-5, sensitive-role revocation:** `POST /api/admin-requests` with `type: ROLE_REVOCATION`
  (Admin). Senior Management approves or rejects through the existing maker-checker endpoints; the DB
  already refuses a decider who is the requester or the beneficiary. The role is removed only on
  approval (`user.role_revoked` audit). The direct remove endpoint still refuses sensitive roles.
- **OD-6, disposal review and legal hold:** `/api/retention-reviews` (Auditor, Senior Management).
  The Auditor marks records reviewed and places or lifts a legal hold (reason required). Senior
  Management approves or rejects disposal of a reviewed record that is not on hold. Placing a hold on a
  record approved for disposal withdraws the approval. A DB CHECK forbids "on hold and approved". All
  actions audited. **Disposal execution remains disabled until EX-11** (legal opinion): an approval is a
  recorded decision; no code path destroys a record.

## 5. Migration 0007 (additive)

New nullable/defaulted columns on `approval_steps` and `retention_reviews`, a new enum value
`ROLE_REVOCATION`, a new enum `disposal_decision`, CHECK constraints, and two triggers that freeze
closed approval cycles and their steps. No existing row changes meaning; existing grants cover the new
columns. Applied in production through `release.js` after a verified pre-migration backup.

## 6. Tests

`apps/api/src/modules/approvals/__tests__/approvals.db.test.ts` (CI, disposable PostgreSQL): submission
checks; cycle and snapshot; self-approval, outsider, stale version and double decision refused; step-up;
rejection reason; resubmission to cycle 2 with cycle 1 frozen; withdraw; supplier suspension; post-approval
cancel; OD-1 add-only in both directions and its restrictions; delegation request/approval/decision as
delegate, overlap, missing authority, end early; OD-5 maker-checker including the beneficiary; OD-6 full
flow including the DB CHECK.

## 7. Policy FIN-POL-007 v2.1 (owner-approved change, 2026-11-19)

| Amount (VAT-inclusive) | Chain                                                                     |
| ---------------------- | ------------------------------------------------------------------------- |
| < 7,500                | PM (budget overrun adds Finance and CEO, as before)                       |
| 7,500 to < 50,000      | PM → Finance (was from 10,000 under v2.0)                                 |
| 50,000 to < 300,000    | PM → Finance → CEO                                                        |
| **≥ 300,000 (new)**    | PM → Finance → **CEO and Deputy CEO** (one parallel stage, both required) |

- **Versioning.** v2.1 is a new policy version (`FIN_POL_007_V2_1`, active). v2.0 (10,000 / 50,000) is kept:
  a cycle keeps the version it started under (§7.1), so requests already in approval are unaffected.
- **Joint executive stage.** From 300,000 the cycle has a CEO step and a DEPUTY_CEO step with the same
  `stage`. Both become PENDING together after Finance; either may decide first; the request stays
  PENDING_APPROVAL until both approved. A rejection by either rejects the request and closes the other
  step.
- **Two different people.** Nobody who decided, or was represented in, one executive step may approve the
  other (`decideStep`), whether as principal, as a holder of both roles, or through a delegation
  (e.g. the Deputy acting for the CEO can't also approve as Deputy). The Deputy CEO step itself is not
  delegable (`CreateDelegationFields`). The audit log shows each approval with its own actor.
- **OD-1 unchanged.** A PM correction still only adds Finance/CEO steps and never removes one; it never
  adds or removes the Deputy CEO step, which comes from the amount alone. At ≥ 300,000 both executive
  steps are present from submission and stay required.
- **Database (migration 0008, additive).** Authority value `DEPUTY_CEO`; `approval_steps.stage`
  (backfilled = `step_order`, so existing cycles stay sequential); the "one PENDING step per cycle" index
  is replaced by "each authority at most once per cycle".
- **Review flags.** Split detection uses the active thresholds, so it now watches 7,500, 50,000 and
  300,000.
- **Tests.** `packages/policy/src/__tests__/policy-v2-1.test.ts` (all boundaries, joint engine) and
  `approvals.db.test.ts` (7,499.99 / 7,500.00 / 7,500.01; 299,999.99 / 300,000.00 / 300,000.01; one
  approval insufficient in either order; same person refused; delegation bypass refused; Deputy CEO not
  delegable; rejection; stale version; OD-1 interaction).

## 8. Four projects

A fourth project started this week. Nothing in the system assumes a fixed number of projects: lists,
filters, request association, project-scoped PM visibility and report summaries were verified with four
projects (`apps/api/src/modules/projects/__tests__/four-projects.db.test.ts`, neutral test projects in a
throwaway database). **The real fourth project's details (name, code, primary/backup PM, members) were
not provided, so it was not created in production.** An Admin can create it from Projects → New project
once those details are available.
