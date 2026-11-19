// Approval workflow and delegations (C1, C2). Spec §6.3, §7.
import { z } from 'zod';

import { IsoDateTime, Money, Reason, RequestNo, Uuid, Version } from '../common.js';
import {
  ApprovalDecision,
  Authority,
  BlockedReason,
  CycleStatus,
  DelegationStatus,
  Priority,
  StepStatus,
} from '../enums.js';

export const SubmitRequest = z.strictObject({ version: Version });
export const WithdrawRequest = z.strictObject({ version: Version });

/**
 * Step decision (§7.4). `version` is the request version the approver saw (409 on mismatch).
 * Rejection needs a reason (D-05). Priority is decided only in the PM step (ND-03).
 * budgetExceptionAck is the explicit acknowledgement of a budget overrun (§5.3 item 4).
 */
export const StepDecisionRequest = z
  .strictObject({
    version: Version,
    decision: ApprovalDecision,
    comment: z.string().trim().max(2000).optional(),
    priorityDecision: Priority.optional(),
    budgetExceptionAck: z.boolean().optional(),
    /**
     * OD-1 (A4, approved option B): the PM step confirms or corrects the requester's budget-overrun
     * answer. A correction to true ADDS the missing FINANCE/CEO steps to the active cycle; a
     * correction to false is recorded but never removes a step. PM step, approval only.
     */
    budgetExceededCorrection: z.boolean().optional(),
  })
  .refine((v) => v.decision !== 'REJECTED' || Boolean(v.comment), {
    message: 'A rejection requires a reason',
    path: ['comment'],
  })
  .refine((v) => v.decision === 'APPROVED' || v.budgetExceededCorrection === undefined, {
    message: 'A budget-flag correction is made with an approval',
    path: ['budgetExceededCorrection'],
  });

export const CancelApprovedRequest = z.strictObject({ version: Version, reason: Reason });

export const ApprovalStepDto = z.strictObject({
  id: Uuid,
  stepOrder: z.number().int().min(1),
  /** Steps sharing a stage run in parallel (policy v2.1: CEO + Deputy CEO from 300,000 SAR). */
  stage: z.number().int().min(1),
  requiredAuthority: Authority,
  status: StepStatus,
  decidedBy: Uuid.nullable(),
  actingForUserId: Uuid.nullable(),
  delegationId: Uuid.nullable(),
  decision: ApprovalDecision.nullable(),
  comment: z.string().nullable(),
  priorityDecision: Priority.nullable(),
  budgetExceptionAck: z.boolean().nullable(),
  /** OD-1: the PM's corrected budget-overrun answer, when the PM changed it. */
  budgetFlagCorrection: z.boolean().nullable(),
  /** True when the step was added to the running cycle by a PM budget-flag correction (OD-1). */
  addedByCorrection: z.boolean(),
  blockedReason: BlockedReason.nullable(),
  assignedAt: IsoDateTime.nullable(),
  decidedAt: IsoDateTime.nullable(),
});

export const ApprovalCycleDto = z.strictObject({
  id: Uuid,
  cycleNo: z.number().int().min(1),
  status: CycleStatus,
  policyCode: z.string(),
  policyVersion: z.string(),
  amountSnapshot: Money,
  requestVersion: Version,
  startedAt: IsoDateTime,
  closedAt: IsoDateTime.nullable(),
  steps: z.array(ApprovalStepDto),
});

/** Timeline of every cycle of a request (C1). */
export const RequestTimelineResponse = z.strictObject({
  requestNo: RequestNo,
  cycles: z.array(ApprovalCycleDto),
});

/** Approver inbox, ordered by priority then oldest waiting (D-12). */
export const InboxItem = z.strictObject({
  stepId: Uuid,
  requestNo: RequestNo,
  title: z.string(),
  totalAmount: Money,
  priority: Priority,
  requiredAuthority: Authority,
  waitingSince: IsoDateTime,
  actingFor: Uuid.nullable(),
  blockedReason: BlockedReason.nullable(),
  badges: z.array(
    z.enum(['URGENT', 'QUOTE_EXCEPTION', 'BUDGET_EXCEEDED', 'BLOCKED', 'ACTING_FOR']),
  ),
});
export const InboxResponse = z.strictObject({ items: z.array(InboxItem) });

// Delegations (C2, §7.5). Multipart form fields; the signed document is the file part.
export const CreateDelegationFields = z
  .strictObject({
    /** Omitted when the delegator files it; required when an Admin files it on their behalf. */
    delegatorId: Uuid.optional(),
    delegateId: Uuid,
    authority: Authority,
    projectIds: z.array(Uuid).max(100).default([]),
    maxAmount: Money.optional(),
    startsAt: IsoDateTime,
    endsAt: IsoDateTime,
    notifiedAt: IsoDateTime.optional(),
  })
  .superRefine((v, ctx) => {
    if (Date.parse(v.endsAt) <= Date.parse(v.startsAt)) {
      ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'End must be after start' });
    }
    if (v.authority === 'PM' && v.projectIds.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['projectIds'],
        message: 'A PM delegation names its projects',
      });
    }
    if (v.authority !== 'PM' && v.projectIds.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['projectIds'],
        message: 'Only PM delegations are scoped to projects',
      });
    }
    // Policy v2.1: the Deputy CEO's own approval in the joint executive stage is not delegable
    // (the delegation model covers PM, FINANCE and CEO, §7.5), so one person can't hold both.
    if (v.authority === 'DEPUTY_CEO') {
      ctx.addIssue({
        code: 'custom',
        path: ['authority'],
        message: 'The Deputy CEO approval is not delegable',
      });
    }
    if (v.delegatorId !== undefined && v.delegatorId === v.delegateId) {
      ctx.addIssue({
        code: 'custom',
        path: ['delegateId'],
        message: 'Cannot delegate to yourself',
      });
    }
  });

export const EndDelegationRequest = z.strictObject({ reason: Reason });
export const RejectDelegationRequest = z.strictObject({ reason: Reason });

export const DelegationDto = z.strictObject({
  id: Uuid,
  delegatorId: Uuid,
  delegateId: Uuid,
  authority: Authority,
  projectIds: z.array(Uuid),
  maxAmount: Money.nullable(),
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
  status: DelegationStatus,
  /** Computed at read time: approved, started, not ended (§7.5). */
  effective: z.boolean(),
  approvedBy: Uuid.nullable(),
  approvedAt: IsoDateTime.nullable(),
  notifiedAt: IsoDateTime.nullable(),
  endedEarlyAt: IsoDateTime.nullable(),
  endedEarlyReason: z.string().nullable(),
  documentAttachmentId: Uuid,
});
