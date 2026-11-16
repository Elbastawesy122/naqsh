# A1: Users, Roles & Governance (verification record)

| Item   | Value                                                                                           |
| ------ | ----------------------------------------------------------------------------------------------- |
| Spec   | `Procurement-System-Analysis-Updated.md` §23.6 (A1), §4.2–§4.4, §8.2, §14.2; D-36, ND-10, ND-21 |
| Branch | `phase/a1-users-governance`                                                                     |
| Rule   | Verified facts only. Anything not executed is marked **Not verified**. No secrets in this file. |

## 1. Scope delivered

| Spec item                    | Where                                                               | Notes                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invite                       | `POST /api/users/invitations`                                       | Regular roles only (F1 contract). Creates an INVITED user, a one-time invitation link (F3), audit `user.invited`; the email is sent when Resend is configured. Duplicate email → 409.                                                                                                                                                                                      |
| Disable / enable             | `POST /api/users/{id}/disable` (reason), `/enable`                  | Disable revokes **every session at once** and expires pending links; audit `user.disabled`; Senior Management is notified when the user holds a sensitive role. Never oneself (so an active admin always remains). Enable returns to ACTIVE (or INVITED if no password was ever set).                                                                                      |
| Regular roles                | `POST /api/users/{id}/roles`, `DELETE /api/users/{id}/roles/{role}` | REQUESTER and PROJECT_MANAGER only; never on oneself; audited and notified in-app.                                                                                                                                                                                                                                                                                         |
| Sensitive roles              | `POST /api/admin-requests` (ROLE_GRANT) → `/approve` or `/reject`   | Maker-checker: Admin files; a Senior Management member who is **neither the requester nor the beneficiary** decides, with step-up. The role exists only after approval (same transaction). Admin can't request a role for itself. Duplicate pending requests → 409. Deciders are notified in-app when a request arrives; the requester and beneficiary when it is decided. |
| Admin requests inbox         | `GET /api/admin-requests`                                           | ADMIN sees its own requests; SENIOR_MANAGEMENT sees all. `AdminRequestDto` gained optional `requestedByName` / `beneficiaryName` (Senior Management has no user lookup).                                                                                                                                                                                                   |
| Project reactivation         | `PROJECT_REACTIVATION` admin request                                | Only for an ARCHIVED project; approval sets it ACTIVE and clears `archived_at`, audited `project.reactivated`. (Archiving itself is A2.)                                                                                                                                                                                                                                   |
| Admin-assisted reset (ND-21) | `POST /api/users/{id}/invitation-link`                              | Returns a one-time link (`Cache-Control: no-store`) to hand over outside the system; revokes all sessions; accepting it sets a new password and requires a new authenticator (F3). Never for oneself. Senior Management is alerted (URGENT) when the account holds a sensitive role.                                                                                       |
| In-app notifications         | `core/notifications/notify.ts`                                      | Shared helper used by every module; written in the business transaction.                                                                                                                                                                                                                                                                                                   |
| Screens                      | `/admin`, `/admin/users`, `/admin/requests`, `/admin/settings`      | Users (search, paging, invite, role actions, sensitive-role request, access link, disable/enable), admin requests (filter, approve/reject; step-up opens the shared dialog), and the F2 settings editor (JSON value + reason, step-up).                                                                                                                                    |

## 2. Acceptance criteria (§23.6 A1)

| Criterion                                      | Result                | Evidence (`apps/api/src/modules/auth/__tests__/users.db.test.ts`)                                                                                                            |
| ---------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin never grants itself a role               | **Pass**              | Self role assignment and a ROLE_GRANT for oneself → 422; sensitive roles through `/roles` → 400 (contract)                                                                   |
| A sensitive role is not active before approval | **Pass**              | Roles unchanged while PENDING; maker gets 403; SM without step-up → 401 `REAUTH_REQUIRED`; the beneficiary SM → 422; another SM with step-up → APPROVED and the role appears |
| A disabled user loses access immediately       | **Pass**              | The disabled user's next request → 401; no live sessions remain                                                                                                              |
| Every change is recorded and notified          | **Pass**              | Audit actions and notification rows asserted for invite, roles, disable/enable, requests, access link, reactivation; the audit chain verifies                                |
| E2E for granting a financial role              | **Not verified here** | The Playwright suite runs against a stub API. The real-API E2E harness is built in I1, where this scenario is added.                                                         |

## 3. Decisions

- **Sensitive-role revocation is not implemented.** The F1 owner decision deferred its policy to A1 "before production use". Inventing one (who removes a CEO or an auditor, with whose approval) would be a governance decision, so it is recorded as **OD-5** in `docs/execution-tracker.md`. Until it is decided, `DELETE /api/users/{id}/roles/{sensitive role}` answers 422, and disabling the user is the way to end that access immediately.

## 4. Verification (local)

| Step                                     | Result                             |
| ---------------------------------------- | ---------------------------------- |
| `pnpm format:check`, `lint`, `typecheck` | **Pass**                           |
| `pnpm test` (unit)                       | **Pass**                           |
| `test:db` auth module                    | **Pass**: 30 tests (F3 19 + A1 11) |
