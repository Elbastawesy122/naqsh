// Domain enums (owned by F1). They mirror the PostgreSQL enums in apps/api/prisma/schema exactly;
// a test in apps/api fails if the two ever differ.
import { z } from 'zod';

const values = <const T extends readonly [string, ...string[]]>(...items: T) => items;

export const ENUMS = {
  Role: values(
    'REQUESTER',
    'PROJECT_MANAGER',
    'FINANCE_MANAGER',
    'CEO',
    'DEPUTY_CEO',
    'SENIOR_MANAGEMENT',
    'ADMIN',
    'AUDITOR',
  ),
  UserStatus: values('INVITED', 'ACTIVE', 'DISABLED'),
  OneTimeTokenPurpose: values('INVITE', 'RESET', 'EMAIL_OTP', 'ASSISTANT', 'UPLOAD'),
  AdminRequestType: values('ROLE_GRANT', 'PROJECT_REACTIVATION', 'ROLE_REVOCATION'),
  AdminRequestStatus: values('PENDING', 'APPROVED', 'REJECTED'),
  OutboxStatus: values('PENDING', 'RETRYING', 'DISPATCHED', 'DEAD', 'EXPIRED'),
  ProjectStatus: values('ACTIVE', 'ARCHIVED'),
  SupplierStatus: values('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REJECTED'),
  RequestStatus: values('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED'),
  Priority: values('URGENT', 'NORMAL', 'LOW'),
  QuoteException: values('NONE', 'SOLE_SOURCE', 'QUOTES_UNAVAILABLE'),
  ReviewFlagType: values('POSSIBLE_SPLIT', 'POSSIBLE_DUPLICATE', 'POSSIBLE_RELATED'),
  ReviewFlagScore: values('HIGH', 'MEDIUM'),
  ReviewFlagStatus: values('OPEN', 'NO_ISSUE', 'FOLLOW_UP'),
  // DEPUTY_CEO (policy v2.1): the second, independent executive approval from 300,000 SAR.
  Authority: values('PM', 'FINANCE', 'CEO', 'DEPUTY_CEO'),
  CycleStatus: values('ACTIVE', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'CANCELLED'),
  StepStatus: values('WAITING', 'PENDING', 'APPROVED', 'REJECTED', 'CLOSED'),
  ApprovalDecision: values('APPROVED', 'REJECTED'),
  BlockedReason: values('SUPPLIER_SUSPENDED', 'NO_ELIGIBLE_APPROVER'),
  DelegationStatus: values('PENDING', 'APPROVED', 'REJECTED', 'ENDED_EARLY'),
  AttachmentCategory: values(
    'QUOTATION',
    'EXCEPTION_SUPPORT',
    'SUPPORTING',
    'DELEGATION_DOC',
    'LEGACY_EVIDENCE',
  ),
  AttachmentValidationStatus: values('PENDING', 'ACCEPTED', 'REJECTED'),
  AttachmentScanStatus: values('NOT_SCANNED'),
  AttachmentStatus: values('ACTIVE', 'VOIDED', 'REPLACED'),
  AuditActorType: values('PRINCIPAL', 'DELEGATE', 'SYSTEM', 'INTEGRATION'),
  RetentionReviewStatus: values('PENDING', 'REVIEWED'),
  /** OD-6: Senior Management's decision on disposing a reviewed record (execution waits for EX-11). */
  DisposalDecision: values('APPROVED', 'REJECTED'),
  DeliveryChannel: values('EMAIL'),
  DeliveryStatus: values('CLAIMED', 'SENT', 'FAILED'),
  LegacyFlag: values(
    'DUPLICATE_CANDIDATE',
    'APPROVAL_EVIDENCE_INCOMPLETE',
    'IDENTITY_UNVERIFIED',
    'DELEGATION_DOC_NEEDED',
  ),
  LegacyVerificationStatus: values('UNVERIFIED', 'NEEDS_REVIEW', 'REVIEWED'),
  // AI support (AI1, §13.2-13.3): the four capabilities, run outcome, human decision on a suggestion.
  AiCapability: values('DOC', 'REVIEW', 'ASSIST', 'INSIGHT'),
  AiRunStatus: values('STARTED', 'SUCCEEDED', 'FAILED', 'OUTPUT_REJECTED'),
  AiSuggestionStatus: values('PENDING_REVIEW', 'ACCEPTED', 'DISMISSED'),
} as const;

export const Role = z.enum(ENUMS.Role);
export type Role = z.infer<typeof Role>;
export const UserStatus = z.enum(ENUMS.UserStatus);
export const AdminRequestType = z.enum(ENUMS.AdminRequestType);
export const DisposalDecision = z.enum(ENUMS.DisposalDecision);
export const RetentionReviewStatus = z.enum(ENUMS.RetentionReviewStatus);
export const AdminRequestStatus = z.enum(ENUMS.AdminRequestStatus);
export const ProjectStatus = z.enum(ENUMS.ProjectStatus);
export const SupplierStatus = z.enum(ENUMS.SupplierStatus);
export const RequestStatus = z.enum(ENUMS.RequestStatus);
export type RequestStatus = z.infer<typeof RequestStatus>;
export const Priority = z.enum(ENUMS.Priority);
export type Priority = z.infer<typeof Priority>;
export const QuoteException = z.enum(ENUMS.QuoteException);
export const ReviewFlagType = z.enum(ENUMS.ReviewFlagType);
export const ReviewFlagScore = z.enum(ENUMS.ReviewFlagScore);
export const ReviewFlagStatus = z.enum(ENUMS.ReviewFlagStatus);
export const Authority = z.enum(ENUMS.Authority);
export type Authority = z.infer<typeof Authority>;
export const CycleStatus = z.enum(ENUMS.CycleStatus);
export const StepStatus = z.enum(ENUMS.StepStatus);
export const ApprovalDecision = z.enum(ENUMS.ApprovalDecision);
export const BlockedReason = z.enum(ENUMS.BlockedReason);
export const DelegationStatus = z.enum(ENUMS.DelegationStatus);
export const AttachmentCategory = z.enum(ENUMS.AttachmentCategory);
export const AttachmentValidationStatus = z.enum(ENUMS.AttachmentValidationStatus);
export const AttachmentScanStatus = z.enum(ENUMS.AttachmentScanStatus);
export const AttachmentStatus = z.enum(ENUMS.AttachmentStatus);
export const AuditActorType = z.enum(ENUMS.AuditActorType);
export const LegacyFlag = z.enum(ENUMS.LegacyFlag);
export const LegacyVerificationStatus = z.enum(ENUMS.LegacyVerificationStatus);
export const AiCapability = z.enum(ENUMS.AiCapability);
export type AiCapability = z.infer<typeof AiCapability>;
export const AiRunStatus = z.enum(ENUMS.AiRunStatus);
export const AiSuggestionStatus = z.enum(ENUMS.AiSuggestionStatus);

/** Sensitive roles: granted only through a maker-checker admin request (§4.3, D-36, ND-10). */
export const SENSITIVE_ROLES = [
  'FINANCE_MANAGER',
  'CEO',
  'DEPUTY_CEO',
  'SENIOR_MANAGEMENT',
  'AUDITOR',
  'ADMIN',
] as const satisfies readonly Role[];

/** Regular roles: Admin assigns them directly (§8.2). */
export const REGULAR_ROLES = ['REQUESTER', 'PROJECT_MANAGER'] as const satisfies readonly Role[];

/** Display order for inboxes and lists (D-12): URGENT, then NORMAL, then LOW. */
export const PRIORITY_ORDER = ['URGENT', 'NORMAL', 'LOW'] as const satisfies readonly Priority[];
