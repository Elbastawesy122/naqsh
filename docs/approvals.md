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
