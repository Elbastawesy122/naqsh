# Owner decision requests

> **All three decisions were approved by the owner on 2026-11-18:** OD-1 = option B (add-only), OD-5 = maker-checker revocation (Admin requests, Senior Management decides, no self-approval), OD-6 = Auditor reviews and sets legal holds, Senior Management approves disposal, no disposal under hold. They are implemented in the C1 PR. The text below is the request as it was submitted.

Three governance decisions block roadmap work. Nothing below has been decided by the engineering
side: the options are taken from the specification and the implementation records, and each
recommendation is only a recommendation. Every other independent item has been completed (see
`docs/execution-tracker.md`).

## OD-1 (A4): does a Project Manager's budget-flag correction change an active approval chain?

| Item           | Detail                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Exact question | §5.3 item 2: «مدير المشروع يؤكد الوسم أو يصححه في مرحلته (التصحيح يُسجل)». When the PM corrects the requester's "exceeds the approved budget" answer during the PM step, what happens to the FINANCE/CEO steps of the running cycle?                                                                                                                                                                                                 |
| Why it blocks  | C1 (approval workflow) builds the chain at submission and runs it. Without this rule C1 either silently drops a required approval or invents authority. C2, AG2, AG3 and I1 follow C1. In the demo, requests therefore stay in DRAFT (no submit or approval queue)                                                                                                                                                                   |
| What is fixed  | A budget overrun adds FINANCE and CEO and never removes or skips a step (§5.3 items 4–5, `packages/policy/src/approval-chain.ts`); a cycle keeps its snapshot (§7.1); a PM decision inside the step (priority) does not restart the cycle (ND-03)                                                                                                                                                                                    |
| Options        | **A. Record only:** the correction is audited and shown; the chain stays as submitted. Risk: a "no → yes" correction leaves FINANCE/CEO approval missing. **B. Add-only:** a "no → yes" correction appends the missing FINANCE/CEO steps to the active cycle; "yes → no" is recorded but never removes a step. **C. New cycle:** any correction that changes the chain ends the cycle and starts a new one with the recomputed chain |
| Recommendation | **B (add-only).** It is the only option that can never lose a required approval (§5.3 item 5) and keeps every step already decided. C is equally safe but makes the requester and earlier approvers repeat work; A conflicts with the purpose of the budget flag                                                                                                                                                                     |
| Continues now  | Everything else: D2, AI1, attachments, reports, n8n and the production demo are done or live. C1 can start the day this is answered                                                                                                                                                                                                                                                                                                  |

## OD-5: who may revoke a sensitive role, and with what approval?

| Item           | Detail                                                                                                                                                                                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exact question | Who may remove FINANCE_MANAGER, CEO, DEPUTY_CEO, SENIOR_MANAGEMENT, AUDITOR or ADMIN from a user, and does it need a second person's approval?                                                                                                                             |
| Why it blocks  | Production (institutional) use of A1. Today, granting these roles is maker-checker (Admin requests, Senior Management approves, D-36), but there is no revocation path: disabling the whole user is the only way to end that access (`docs/domain-contracts.md` §4 item 5) |
| Options        | **A. Maker-checker, like granting:** Admin files a revocation request, Senior Management approves. **B. Senior Management alone.** **C. Admin alone, audited**                                                                                                             |
| Recommendation | **A.** It mirrors the approved grant flow (D-36, ND-10), keeps separation of duties, and reuses the existing admin-request mechanism (a new request type)                                                                                                                  |
| Continues now  | Everything. The demo is unaffected; before institutional use, disabling the user remains the safe interim control                                                                                                                                                          |

## OD-6: who reviews records due for disposal and sets the legal hold?

| Item           | Detail                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Exact question | Which role reviews the records the retention job marks as eligible (CFG-12, 3 years), which role may set or clear the legal hold (dispute, audit, obligation, §20.3), and who approves a disposal once EX-11 allows it?  |
| Why it blocks  | The D3 retention review screen and its endpoints. The identification job exists; **disposal itself stays disabled until EX-11** regardless of this answer                                                                |
| Options        | **A. Auditor reviews and sets the legal hold; Senior Management approves disposal.** **B. Admin reviews; Senior Management approves.** **C. Senior Management does both**                                                |
| Recommendation | **A.** The Auditor is the independent, read-only role over records; a legal hold is a compliance act; disposal needs a second, senior approver. Admin is excluded from record content elsewhere (e.g. attachments, §8.3) |
| Continues now  | Everything. Backups (daily, 30-day retention, checksum) and restore logging (D-44, D-45) are unaffected                                                                                                                  |

## External inputs still outstanding (owner or third parties)

| #            | Needed for                                    | Effect today                                                                                                                       |
| ------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| EX-08        | Email to anyone but the Resend owner inbox    | Notifications to other addresses are recorded as skipped (WF-01..03 allowlist). Needs the company domain and DNS records in Resend |
| EX-13, EX-18 | Any live AI (I5)                              | AI1 ships with every capability off and the release gate closed                                                                    |
| EX-11        | Enabling disposal                             | Disposal stays disabled                                                                                                            |
| EX-12        | WhatsApp evidence excerpts on historical data | Plain review notes work; excerpt fields are hidden and refused                                                                     |
| EX-01…EX-07  | Institutional go-live (I3, I4)                | The deployment is a demo with no real data                                                                                         |
| OD-2 (rest)  | B2 production acceptance across browsers      | Upload verified in Chromium (CI) and through the production proxy; a manual check in Safari/Firefox by the owner remains           |
