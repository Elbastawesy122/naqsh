# Demonstration environment: open signup with a chosen role

| Item     | Value                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Decision | Owner, 2026-11-17: the production deployment `naqsh-sand.vercel.app` is a **test/demonstration** environment, not an institutional system |
| Scope    | Public self-registration with **any** real role, active at once; persistent demo banner                                                   |
| Switches | API `DEMO_OPEN_SIGNUP=true` (+ optional `DEMO_SIGNUP_ROLES`), web `NAQSH_DEMO_MODE=true`                                                  |
| Default  | Both off. Every other deployment (and the code's default) has no signup and no banner                                                     |

## What a visitor gets

1. `/signup` (Arabic, RTL): full name, email, password, password confirmation, and a role list
   taken from the server (`GET /api/auth/signup`). It shows the eight real roles: مقدم طلب
   (REQUESTER), مدير مشروع (PROJECT_MANAGER), المدير المالي (FINANCE_MANAGER), الرئيس التنفيذي (CEO),
   نائب الرئيس التنفيذي (DEPUTY_CEO), الإدارة العليا (SENIOR_MANAGEMENT), مسؤول النظام (ADMIN) and
   مدقق (AUDITOR). The approver roles are PROJECT_MANAGER, FINANCE_MANAGER and CEO. The system has no
   "Procurement Officer" role, so none is offered and nothing is relabelled.
2. `POST /api/auth/signup` validates the role against the `Role` enum and applies the normal
   password rules (12+ characters, common-password list, not the email). It hashes the password
   exactly as invitations do and creates the account **ACTIVE** with that role. A duplicate email
   gets 409. It is rate-limited like the other auth actions and audited as `user.self_registered`
   with the role.
3. Sign-in is unchanged and real: password, then the mandatory authenticator (MFA) enrollment at
   first sign-in (any TOTP app), then the session. The role's real permissions apply. The
   navigation and screens follow the role. Hiding a link never protects anything; the API enforces
   every permission.

The banner «بيئة تجريبية — Demo Environment — لا تستخدم بيانات حقيقية أو سرية.» is rendered by the root
layout on every page (sign-in, signup, application) when `NAQSH_DEMO_MODE=true`. It is a server-side
variable and is not shipped as client configuration.

**Do not put real company procurement records, confidential documents or personal data in this
environment.** For this reason the EX-10 historical import (D2) is **not** loaded into it.

## Known limits in this release

- Approval screens (C1) and delegations (C2) are still blocked by owner decision OD-1/A4. Approver
  roles can sign in and see what their permissions allow, but there is no approval queue yet, so
  requests stay in DRAFT. Requesters can attach quotations to their drafts.
- Historical data (`/legacy`) shows that nothing was imported: the EX-10 file is real data and is
  not loaded into a demo.
- AI (`/admin/ai`) is visible to Admin with every capability off; it can't be enabled here (I5).
- Email (invitations, resets, notifications) reaches only the Resend account owner's inbox until
  EX-08. Signup doesn't need email.

## Switching the demo off (before any institutional use)

1. Railway `naqsh-api`: delete `DEMO_OPEN_SIGNUP` (or set it to `false`), then redeploy.
   `/api/auth/signup` then answers 404 and the page says signup is closed.
2. Vercel `naqsh` (Production): delete `NAQSH_DEMO_MODE` and redeploy the web.
3. Review the self-registered accounts (audit action `user.self_registered`). Disable the ones that
   must not continue (Admin → Users; users are never deleted, §20.4). Re-grant sensitive roles
   through the normal maker-checker flow (A1).
4. Better still, start the institutional deployment from a fresh database, so no demo account or
   demo data carries over.
