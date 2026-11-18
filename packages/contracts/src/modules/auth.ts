// Identity & Access contracts (F3 auth, A1 users and governance). Spec §4, §14.2, §14.3.
import { z } from 'zod';

import { IsoDateTime, Reason, RequiredText, Uuid } from '../common.js';
import { AdminRequestStatus, AdminRequestType, Role, UserStatus } from '../enums.js';

const Email = z
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
const Otp = z.string().regex(/^\d{6}$/, 'Code must be 6 digits');
const OneTimeToken = z.string().min(32).max(512);
/** Minimum length only; the common-password list is checked by the server (§14.2). */
const NewPassword = z.string().min(12).max(256);

export const LoginRequest = z.strictObject({ email: Email, password: z.string().min(1).max(256) });
export const LoginResponse = z.strictObject({
  /** Password accepted; the session is not usable until MFA completes. */
  mfaRequired: z.literal(true),
  methods: z.array(z.enum(['TOTP', 'EMAIL_OTP'])).min(1),
  /**
   * False until the user has confirmed an authenticator (invitation just accepted, or MFA being
   * recovered): the client must run the enrollment step, and EMAIL_OTP is not offered (D-39).
   */
  totpEnrolled: z.boolean(),
});

export const TotpVerifyRequest = z.strictObject({ code: Otp });
export const EmailOtpVerifyRequest = z.strictObject({ code: Otp });
export const ReauthRequest = z.strictObject({ code: Otp });

export const AcceptInvitationRequest = z.strictObject({
  token: OneTimeToken,
  password: NewPassword,
});
export const TotpEnrollResponse = z.strictObject({
  otpauthUri: z.string().startsWith('otpauth://'),
});
export const TotpEnrollConfirmRequest = z.strictObject({ code: Otp });

/**
 * Open demo signup (owner decision 2026-11-17, demo environment only). Server-side switch
 * DEMO_OPEN_SIGNUP; disabled (404) everywhere else. The role is validated against Role.
 */
export const SignupOptionsResponse = z.strictObject({
  enabled: z.boolean(),
  roles: z.array(Role),
});
export const SignupRequest = z.strictObject({
  fullName: RequiredText(200),
  email: Email,
  password: NewPassword,
  role: Role,
});
export const SignupResponse = z.strictObject({ userId: Uuid, role: Role });

export const ForgotPasswordRequest = z.strictObject({ email: Email });
export const ResetPasswordRequest = z.strictObject({ token: OneTimeToken, password: NewPassword });
/** Same response whether or not the email exists (§14.2). */
export const UniformAcceptedResponse = z.strictObject({ accepted: z.literal(true) });

export const MeResponse = z.strictObject({
  user: z.strictObject({
    id: Uuid,
    email: z.string(),
    fullName: z.string(),
    roles: z.array(Role),
  }),
  csrfToken: z.string().min(16),
  session: z.strictObject({
    expiresAt: IsoDateTime,
    reauthValidUntil: IsoDateTime.nullable(),
  }),
});

// Users and governance (A1)
export const UserSummary = z.strictObject({
  id: Uuid,
  fullName: z.string(),
  email: z.string(),
  status: UserStatus,
  roles: z.array(Role),
});

export const InviteUserRequest = z.strictObject({
  email: Email,
  fullName: RequiredText(200),
  /** Regular roles only; sensitive roles go through an admin request. */
  roles: z
    .array(z.enum(['REQUESTER', 'PROJECT_MANAGER']))
    .max(2)
    .default([]),
});
export const AssignRegularRoleRequest = z.strictObject({
  role: z.enum(['REQUESTER', 'PROJECT_MANAGER']),
});
export const DisableUserRequest = z.strictObject({ reason: Reason });

export const CreateAdminRequest = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('ROLE_GRANT'),
    beneficiaryUserId: Uuid,
    role: z.enum(['FINANCE_MANAGER', 'CEO', 'DEPUTY_CEO', 'SENIOR_MANAGEMENT', 'AUDITOR', 'ADMIN']),
    reason: Reason,
  }),
  z.strictObject({
    type: z.literal('PROJECT_REACTIVATION'),
    projectId: Uuid,
    reason: Reason,
  }),
  // OD-5 (approved 2026-11-18): an Admin requests, Senior Management (neither the requester nor
  // the beneficiary) approves; the role is removed only on approval.
  z.strictObject({
    type: z.literal('ROLE_REVOCATION'),
    beneficiaryUserId: Uuid,
    role: z.enum(['FINANCE_MANAGER', 'CEO', 'DEPUTY_CEO', 'SENIOR_MANAGEMENT', 'AUDITOR', 'ADMIN']),
    reason: Reason,
  }),
]);
export const DecideAdminRequest = z.strictObject({ reason: Reason.optional() });
export const RejectAdminRequest = z.strictObject({ reason: Reason });

export const AdminRequestDto = z.strictObject({
  id: Uuid,
  type: AdminRequestType,
  status: AdminRequestStatus,
  payload: z.record(z.string(), z.unknown()),
  requestedBy: Uuid,
  /** Display names for the decider (A1): Senior Management has no user lookup. */
  requestedByName: z.string().optional(),
  beneficiaryName: z.string().nullable().optional(),
  beneficiaryUserId: Uuid.nullable(),
  decidedBy: Uuid.nullable(),
  decidedAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
});
