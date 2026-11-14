// Purchase requests and review flags (B1). Spec §5.2–§5.4, §6.2, §6.4.
// Inputs are strict objects: the client can never send totals, status, number or snapshot fields;
// the server computes them (§6.2 step 2, §15.3).
import { z } from 'zod';

import {
  IsoDateTime,
  Money,
  OptionalText,
  Quantity,
  Reason,
  RequestNo,
  RequiredText,
  Uuid,
  Version,
} from '../common.js';
import {
  Priority,
  QuoteException,
  RequestStatus,
  ReviewFlagScore,
  ReviewFlagStatus,
  ReviewFlagType,
} from '../enums.js';

export const RequestItemInput = z.strictObject({
  description: RequiredText(1000),
  quantity: Quantity,
  unit: RequiredText(50),
  unitPrice: Money,
});

const draftFields = {
  title: RequiredText(300),
  purpose: OptionalText(4000),
  items: z.array(RequestItemInput).min(1).max(200),
  requestedPriority: Priority.default('NORMAL'),
  urgencyReason: OptionalText(1000),
  /** Required before submission; may be unanswered while drafting (§5.3). */
  budgetExceeded: z.boolean().optional(),
  budgetReason: OptionalText(1000),
  quoteException: QuoteException.default('NONE'),
  quoteExceptionReason: OptionalText(2000),
};

interface DraftShape {
  requestedPriority: z.infer<typeof Priority>;
  urgencyReason?: string | undefined;
  budgetExceeded?: boolean | undefined;
  budgetReason?: string | undefined;
  quoteException: z.infer<typeof QuoteException>;
  quoteExceptionReason?: string | undefined;
}

/** Conditional required reasons, mirrored by CHECK constraints in migration 0001. */
const draftRules = (value: DraftShape, ctx: z.RefinementCtx) => {
  if (value.requestedPriority === 'URGENT' && !value.urgencyReason) {
    ctx.addIssue({ code: 'custom', path: ['urgencyReason'], message: 'URGENT requires a reason' });
  }
  if (value.budgetExceeded === true && !value.budgetReason) {
    ctx.addIssue({
      code: 'custom',
      path: ['budgetReason'],
      message: 'Exceeding the budget requires a reason',
    });
  }
  if (value.quoteException !== 'NONE' && !value.quoteExceptionReason) {
    ctx.addIssue({
      code: 'custom',
      path: ['quoteExceptionReason'],
      message: 'A quotation exception requires a justification',
    });
  }
};

export const CreateDraftRequest = z
  .strictObject({ projectId: Uuid, departmentId: Uuid, supplierId: Uuid, ...draftFields })
  .superRefine(draftRules);

/** Project and department are fixed after creation (D-08, D-09); only the supplier may change. */
export const UpdateDraftRequest = z
  .strictObject({ version: Version, supplierId: Uuid, ...draftFields })
  .superRefine(draftRules);

/** "Create a new request from this one" with a supersedes link (D-04). */
export const SupersedeRequest = z.strictObject({ reason: Reason });
export const CancelRequest = z.strictObject({ version: Version, reason: Reason });

export const RequestItemDto = z.strictObject({
  lineNo: z.number().int().min(1),
  description: z.string(),
  quantity: z.string(),
  unit: z.string(),
  unitPrice: Money,
  lineTotal: Money,
});

export const SupplierSnapshot = z.strictObject({
  id: Uuid,
  name: z.string(),
  crNumber: z.string().nullable(),
  vatNumber: z.string().nullable(),
  capturedAt: IsoDateTime,
});

export const PurchaseRequestDto = z.strictObject({
  id: Uuid,
  requestNo: RequestNo,
  projectId: Uuid,
  departmentId: Uuid,
  requesterId: Uuid,
  supplier: SupplierSnapshot,
  title: z.string(),
  purpose: z.string().nullable(),
  totalAmount: Money,
  status: RequestStatus,
  version: Version,
  requestedPriority: Priority,
  priority: Priority,
  urgencyReason: z.string().nullable(),
  budgetExceeded: z.boolean().nullable(),
  budgetReason: z.string().nullable(),
  quoteException: QuoteException,
  quoteExceptionReason: z.string().nullable(),
  supersedesRequestNo: RequestNo.nullable(),
  cancelledAfterApproval: z.boolean(),
  items: z.array(RequestItemDto),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const RequestListQuery = z.strictObject({
  status: RequestStatus.optional(),
  projectId: Uuid.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const ReviewFlagDto = z.strictObject({
  id: Uuid,
  type: ReviewFlagType,
  requestNo: RequestNo,
  relatedRequestNo: RequestNo,
  indicators: z.record(z.string(), z.unknown()),
  score: ReviewFlagScore,
  status: ReviewFlagStatus,
  reviewNote: z.string().nullable(),
  createdAt: IsoDateTime,
});
/** Closing a flag: "reviewed, no issue" or "needs follow-up", always with a note (§5.4). */
export const ReviewFlagDecisionRequest = z.strictObject({
  status: z.enum(['NO_ISSUE', 'FOLLOW_UP']),
  note: Reason,
});
