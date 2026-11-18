// Attachments (B2), audit (D1), historical data (D2), reports (E2), notifications and
// integration screen (N1), settings (F2). Spec §10, §11, §12, §16.3, §20.
import { z } from 'zod';

import { IsoDateTime, Money, Reason, RequestNo, RequiredText, Uuid } from '../common.js';
import {
  AttachmentCategory,
  AttachmentScanStatus,
  AttachmentStatus,
  AttachmentValidationStatus,
  AuditActorType,
  DisposalDecision,
  LegacyFlag,
  LegacyVerificationStatus,
  Priority,
  RequestStatus,
  RetentionReviewStatus,
} from '../enums.js';

// Attachments (§10.1). The file itself is the multipart "file" part; these are the other fields.
export const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/jpeg',
  'image/png',
] as const;

export const UploadAttachmentFields = z.strictObject({
  category: z.enum(['QUOTATION', 'EXCEPTION_SUPPORT', 'SUPPORTING']),
});
export const VoidAttachmentRequest = z.strictObject({ reason: Reason });
/**
 * §14.4 upload fallback (T-05 measured: Vercel Hobby caps proxied bodies at ~4.5 MB). A short-lived,
 * single-use token for ONE upload or replace by the signed-in user, sent in the X-Upload-Token header
 * (never a cookie) to `uploadUrl` on the Railway origin. `uploadUrl` is null where the direct path is
 * not configured (local development): the client then uses the same-origin endpoint.
 */
export const UploadTokenResponse = z.strictObject({
  token: z.string().min(1),
  uploadUrl: z.url().nullable(),
  expiresAt: IsoDateTime,
});

export const AttachmentDto = z.strictObject({
  id: Uuid,
  category: AttachmentCategory,
  originalName: z.string(),
  detectedMime: z.enum(ALLOWED_MIME_TYPES),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  validationStatus: AttachmentValidationStatus,
  scanStatus: AttachmentScanStatus,
  status: AttachmentStatus,
  replacedById: Uuid.nullable(),
  uploadedBy: Uuid,
  createdAt: IsoDateTime,
});

// Audit (§11). Entries carry ids only (ND-26).
export const AuditQuery = z.strictObject({
  entityType: z.string().max(100).optional(),
  entityId: z.string().max(100).optional(),
  actorUserId: Uuid.optional(),
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
  afterSeq: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export const AuditLogEntryDto = z.strictObject({
  seq: z.string().regex(/^\d+$/),
  occurredAt: IsoDateTime,
  actorUserId: Uuid.nullable(),
  actorType: AuditActorType,
  delegationId: Uuid.nullable(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string().nullable(),
  changes: z.record(z.string(), z.unknown()).nullable(),
  correlationId: z.string(),
  prevHash: z.string().nullable(),
  hash: z.string(),
});
export const AuditVerifyResponse = z.strictObject({
  valid: z.boolean(),
  checkedFromSeq: z.string(),
  checkedToSeq: z.string(),
  firstInvalidSeq: z.string().nullable(),
});
export const AuditExportRequest = z.strictObject({
  fromSeq: z.coerce.number().int().min(1).optional(),
  toSeq: z.coerce.number().int().min(1).optional(),
  reason: Reason,
});
/** Manifest shipped with every export (D-37). */
export const AuditExportManifest = z.strictObject({
  exportedBy: Uuid,
  exportedAt: IsoDateTime,
  fromSeq: z.string(),
  toSeq: z.string(),
  rowCount: z.number().int().min(0),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
/** The export itself: the CSV text (UTF-8 with BOM; `sha256` covers its UTF-8 bytes) and its manifest. */
export const AuditExportResponse = z.strictObject({
  manifest: AuditExportManifest,
  csv: z.string(),
});
/** One page of the audit log, oldest first; `nextAfterSeq` continues the listing. */
export const AuditLogPage = z.strictObject({
  items: z.array(AuditLogEntryDto),
  nextAfterSeq: z.string().nullable(),
});

// Historical data (§20)
export const LegacyRequestDto = z.strictObject({
  id: Uuid,
  legacyRequestNo: z.string().nullable(),
  sourceRowNo: z.number().int().min(1),
  raw: z.record(z.string(), z.unknown()),
  originalAmountText: z.string().nullable(),
  normalizedAmount: Money.nullable(),
  normalizationNote: z.string().nullable(),
  flags: z.array(LegacyFlag),
  verificationStatus: LegacyVerificationStatus,
});
/** Evidence excerpt length is configurable (ND-28, default 500); the server enforces it. */
export const AddLegacyReviewNoteRequest = z.strictObject({
  note: RequiredText(4000),
  verificationStatus: LegacyVerificationStatus.optional(),
  evidenceRef: z
    .strictObject({
      messageAt: IsoDateTime,
      senderAsShown: RequiredText(200),
    })
    .optional(),
  excerpt: z.string().trim().max(2000).optional(),
});

// Reports (E2, §12.4). Aggregates only, no personal details on the dashboard.
export const ReportQuery = z.strictObject({
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
  projectId: Uuid.optional(),
  format: z.enum(['json', 'csv']).default('json'),
});
export const StatusSummaryRow = z.strictObject({
  status: RequestStatus,
  count: z.number().int().min(0),
  totalAmount: Money,
});
export const ReportSummaryResponse = z.strictObject({
  byStatus: z.array(StatusSummaryRow),
  byProject: z.array(
    z.strictObject({ projectId: Uuid, count: z.number().int().min(0), totalAmount: Money }),
  ),
  averageApprovalHours: z.number().min(0).nullable(),
  overdueSteps: z.number().int().min(0),
  budgetExceededCount: z.number().int().min(0),
  quoteExceptionCount: z.number().int().min(0),
  /** Transparency indicator for D-21 (ND-38). */
  multiStepSamePersonCount: z.number().int().min(0),
  /** True for Admin's operational view (§8.2): counts and timings only, amounts reported as 0. */
  amountsHidden: z.boolean(),
});
/** Approver performance (D-57): Finance Manager and Senior Management only. */
export const ApproverPerformanceResponse = z.strictObject({
  items: z.array(
    z.strictObject({
      userId: Uuid,
      fullName: z.string(),
      decisions: z.number().int().min(0),
      approvals: z.number().int().min(0),
      rejections: z.number().int().min(0),
      averageDecisionHours: z.number().min(0).nullable(),
    }),
  ),
});

// Notifications (N1)
export const NotificationDto = z.strictObject({
  id: Uuid,
  type: z.string(),
  title: z.string(),
  link: z.string().nullable(),
  priority: Priority,
  readAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
});
export const IntegrationEventDto = z.strictObject({
  eventId: Uuid,
  eventType: z.string(),
  status: z.enum(['PENDING', 'RETRYING', 'DISPATCHED', 'DEAD', 'EXPIRED']),
  attempts: z.number().int().min(0),
  lastError: z.string().nullable(),
  createdAt: IsoDateTime,
});
export const AcknowledgeFailureRequest = z.strictObject({ note: Reason.optional() });

// Settings (F2, §16.3): values are validated per key against the CFG defaults defined in F5.
export const SettingKey = z.string().regex(/^CFG-\d{2}(\.[a-z_]+)?$/);
export const UpdateSettingRequest = z.strictObject({ value: z.unknown(), reason: Reason });

/** Request number of the record a component belongs to, used in links. */
export const RequestRef = z.strictObject({ requestNo: RequestNo });

// Retention review and legal hold (D3 + OD-6, approved 2026-11-18; §20.3, D-56).
// The Auditor reviews records the daily job marked eligible and places or lifts a legal hold;
// Senior Management approves or rejects disposal of a reviewed record that is not on hold.
// Disposal itself stays disabled until EX-11 (legal opinion): approval is a recorded decision.
export const RetentionReviewDto = z.strictObject({
  id: Uuid,
  entityType: z.string(),
  entityId: z.string(),
  /** Request number when the record is a purchase request (display only). */
  reference: z.string().nullable(),
  eligibleAt: IsoDateTime,
  status: RetentionReviewStatus,
  reviewedBy: Uuid.nullable(),
  reviewedAt: IsoDateTime.nullable(),
  legalHold: z.boolean(),
  legalHoldReason: z.string().nullable(),
  legalHoldSetBy: Uuid.nullable(),
  legalHoldSetAt: IsoDateTime.nullable(),
  disposalDecision: DisposalDecision.nullable(),
  disposalDecidedBy: Uuid.nullable(),
  disposalDecidedAt: IsoDateTime.nullable(),
  disposalDecisionReason: z.string().nullable(),
  /** Always false until EX-11: no disposal code path exists. */
  disposalEnabled: z.boolean(),
});
export const RetentionReviewListQuery = z.strictObject({
  status: RetentionReviewStatus.optional(),
  legalHold: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const RetentionReviewListResponse = z.strictObject({
  items: z.array(RetentionReviewDto),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int().min(0),
});
/** The Auditor marks a record reviewed (optionally with a note). */
export const ReviewRetentionRequest = z.strictObject({
  note: z.string().trim().max(2000).optional(),
});
/** Place (with a reason: dispute, audit, obligation) or lift (with a reason) a legal hold. */
export const SetLegalHoldRequest = z.strictObject({ legalHold: z.boolean(), reason: Reason });
/** Senior Management's disposal decision; a reason is always required. */
export const DisposalDecisionRequest = z.strictObject({
  decision: DisposalDecision,
  reason: Reason,
});
