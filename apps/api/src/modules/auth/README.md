# Module: auth

Owner: **F3** (authentication and MFA), then **A1** (users, roles and governance).

- `auth.service.ts`: login (password step → pre-MFA session), TOTP and email-OTP verification, enrollment, MFA recovery, re-authentication, logout, invitations, password reset, first admin.
- `auth.routes.ts`: the F3 catalog endpoints. Access rules come from the F1 catalog via the core registry.
- `crypto/`: Argon2id passwords, common-password check, TOTP (RFC 6238), AES-256-GCM secret box, one-time tokens and OTP hashing.
- `mail.ts`: Arabic auth emails through Resend (D-49), disabled without `RESEND_API_KEY` + `MAIL_FROM` (ND-21).
- `rate-limit.ts`: in-memory per-email and per-client limits (D-42).

Verification record and decisions: [`docs/auth.md`](../../../../../docs/auth.md).
