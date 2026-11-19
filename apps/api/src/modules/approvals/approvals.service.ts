// Approval workflow (C1, §6.3–§7.4; D-03, D-05, D-06, D-10, D-12, D-21, D-23, M-02, ND-01, ND-02,
// ND-03, ND-39) with OD-1 (approved 2026-11-18, option B):
//   a PM budget-flag correction may ADD the missing FINANCE/CEO steps to the running cycle and never
//   removes a step that is already required.
//
// Rules come from @naqsh/policy (F5); this file gathers facts, asks the policy, and writes the
// result, the audit entry, the in-app notifications and the outbox events in ONE transaction.
// Concurrency: every state change locks the request row (FOR UPDATE) and checks `version`, so two
// approvers pressing at once get one success and one 409 (§6.5). Closed cycles are frozen in the
// database (migration 0007 trigger).
// Delegations (C2) plug in through `delegationFactsFor`: authority is resolved at decision time.
import type { ApprovalCycleDto, Authority, InboxItem, StepDecisionRequest } from '@naqsh/contracts';
import {
  ACTIVE_POLICY_VERSION,
  applyStepDecision,
  buildCycleSteps,
  closeActiveCycle,
  type DelegationFacts,
  determineApprovalChain,
  determineEligibleApprovers,
  evaluateBudgetDeclaration,
  evaluateQuoteRequirement,
  evaluateStepDecision,
  findPolicyVersion,
  resolveDecisionCapacity,
  sortByPriority,
} from '@naqsh/policy';
import type { z } from 'zod';

import {
  AppError,
  appUrl,
  type AuthSession,
  type Config,
  type Db,
  enqueueEvent,
  type EventRecipient,
  getSettings,
  notifyUsers,
  type Tx,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import { attachmentFactsOf } from '../attachments/index.js';
import { readableWhere, toRequestDto } from '../requests/index.js';

export const STEP_LABELS: Readonly<Record<Authority, string>> = {
  PM: 'مدير المشروع',
  FINANCE: 'المدير المالي',
  CEO: 'الرئيس التنفيذي',
  DEPUTY_CEO: 'نائب الرئيس التنفيذي',
};

export interface ApprovalDeps {
  readonly db: Db;
  readonly config: Pick<Config, 'APP_ORIGINS'>;
}

const REQUEST_INCLUDE = {
  items: { orderBy: { lineNo: 'asc' as const } },
  supersedes: { select: { requestNo: true } },
} as const;

const money = (value: { toFixed(digits: number): string }) => value.toFixed(2);

// ------------------------------------------------------------------------------------------------
// Facts
// ------------------------------------------------------------------------------------------------

/** Principal holders of a step's authority (§7.3): primary PM of the project, or role holders. */
const principalsFor = async (
  tx: Db | Tx,
  authority: Authority,
  primaryPmId: string | null,
): Promise<string[]> => {
  if (authority === 'PM') {
    if (!primaryPmId) return [];
    const pm = await tx.user.findFirst({
      where: { id: primaryPmId, status: 'ACTIVE', roles: { some: { role: 'PROJECT_MANAGER' } } },
      select: { id: true },
    });
    return pm ? [pm.id] : [];
  }
  // Policy v2.1: the DEPUTY_CEO step's principals are the Deputy CEO role holders.
  const role =
    authority === 'FINANCE' ? 'FINANCE_MANAGER' : authority === 'CEO' ? 'CEO' : 'DEPUTY_CEO';
  return (
    await tx.user.findMany({
      where: { status: 'ACTIVE', roles: { some: { role } } },
      select: { id: true },
      orderBy: { id: 'asc' },
    })
  ).map((u) => u.id);
};

/** C2 hook: approved delegations for an authority, as policy facts (validity checked at `at`). */
export const delegationFactsFor = async (
  tx: Db | Tx,
  authority: Authority,
): Promise<DelegationFacts[]> =>
  (
    await tx.delegation.findMany({
      where: { authority, status: 'APPROVED', delegate: { status: 'ACTIVE' } },
      select: {
        id: true,
        delegatorId: true,
        delegateId: true,
        authority: true,
        maxAmount: true,
        status: true,
        startsAt: true,
        endsAt: true,
        projects: { select: { projectId: true } },
      },
    })
  ).map((d) => ({
    id: d.id,
    delegatorId: d.delegatorId,
    delegateId: d.delegateId,
    authority: d.authority,
    projectIds: d.projects.map((p) => p.projectId),
    maxAmount: d.maxAmount ? money(d.maxAmount) : null,
    status: d.status,
    startsAt: d.startsAt.toISOString(),
    endsAt: d.endsAt.toISOString(),
  }));

interface StepContextInput {
  readonly requesterId: string;
  readonly projectId: string;
  readonly primaryPmId: string | null;
  readonly amount: string;
  readonly authority: Authority;
}

const authorityContext = async (tx: Db | Tx, input: StepContextInput, at: Date) => ({
  requesterId: input.requesterId,
  requiredAuthority: input.authority,
  projectId: input.projectId,
  totalAmount: input.amount,
  principalUserIds: await principalsFor(tx, input.authority, input.primaryPmId),
  delegations: await delegationFactsFor(tx, input.authority),
  at: at.toISOString(),
});

const recipientsFor = async (tx: Tx, userIds: readonly string[], role: string) =>
  (
    await tx.user.findMany({
      where: { id: { in: [...new Set(userIds)] }, status: 'ACTIVE' },
      select: { id: true, fullName: true, email: true },
      orderBy: { id: 'asc' },
    })
  ).map((u): EventRecipient => ({
    user_id: u.id,
    name: u.fullName,
    email: u.email,
    role_in_event: role,
  }));

const usersWithRole = async (tx: Tx, roles: readonly ('SENIOR_MANAGEMENT' | 'FINANCE_MANAGER')[]) =>
  (
    await tx.user.findMany({
      where: { status: 'ACTIVE', roles: { some: { role: { in: [...roles] } } } },
      select: { id: true },
    })
  ).map((u) => u.id);

/** The cycle's effective budget-overrun answer: the requester's, or a PM correction to "yes". */
const effectiveBudgetExceeded = (
  snapshotAnswer: boolean,
  steps: readonly { budgetFlagCorrection: boolean | null }[],
) => snapshotAnswer || steps.some((s) => s.budgetFlagCorrection === true);

const snapshotBudget = (snapshot: unknown): boolean =>
  (snapshot as { budgetExceeded?: boolean } | null)?.budgetExceeded === true;

// ------------------------------------------------------------------------------------------------
// Locking and loading
// ------------------------------------------------------------------------------------------------

const lockRequest = async (tx: Tx, where: { requestNo: string } | { id: string }) => {
  const locked =
    'requestNo' in where
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM purchase_requests WHERE request_no = ${where.requestNo} FOR UPDATE`
      : await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM purchase_requests WHERE id = ${where.id}::uuid FOR UPDATE`;
  const id = locked[0]?.id;
  if (!id) throw new AppError('NOT_FOUND');
  return tx.purchaseRequest.findUniqueOrThrow({
    where: { id },
    include: {
      ...REQUEST_INCLUDE,
      project: { select: { name: true, status: true, primaryPmId: true } },
      supplier: { select: { status: true } },
    },
  });
};
type LockedRequest = Awaited<ReturnType<typeof lockRequest>>;

const activeCycleOf = (tx: Tx, requestId: string) =>
  tx.approvalCycle.findFirst({
    where: { requestId, status: 'ACTIVE' },
    include: { steps: { orderBy: { stepOrder: 'asc' } } },
  });

const ownOrNotFound = (request: LockedRequest, actor: AuthSession) => {
  // Only the requester manages its request (requests.manage_own); others can't probe numbers.
  if (request.requesterId !== actor.userId) throw new AppError('NOT_FOUND');
};

const assertVersion = (request: { version: number }, version: number) => {
  if (request.version !== version) throw new AppError('VERSION_CONFLICT');
};

const requestDto = async (tx: Tx, id: string) =>
  toRequestDto(
    await tx.purchaseRequest.findUniqueOrThrow({ where: { id }, include: REQUEST_INCLUDE }),
  );

// ------------------------------------------------------------------------------------------------
// Step assignment (who is told, or why nobody can decide)
// ------------------------------------------------------------------------------------------------

const assignStep = async (
  deps: ApprovalDeps,
  tx: Tx,
  request: LockedRequest,
  step: { id: string; requiredAuthority: Authority },
  amount: string,
  correlationId: string,
  now: Date,
) => {
  const eligible = determineEligibleApprovers(
    await authorityContext(
      tx,
      {
        requesterId: request.requesterId,
        projectId: request.projectId,
        primaryPmId: request.project.primaryPmId,
        amount,
        authority: step.requiredAuthority,
      },
      now,
    ),
  );
  const supplierBlocked = request.supplier.status !== 'ACTIVE';
  const blockedReason = supplierBlocked ? 'SUPPLIER_SUSPENDED' : (eligible.blockedReason ?? null);
  await tx.approvalStep.update({
    where: { id: step.id },
    data: { status: 'PENDING', assignedAt: now, blockedReason },
  });
  const link = appUrl(deps.config.APP_ORIGINS, `/requests/${request.requestNo}`);
  const label = STEP_LABELS[step.requiredAuthority];
  const approverIds = eligible.eligible.map((c) => c.userId);
  if (approverIds.length > 0) {
    await notifyUsers(tx, approverIds, {
      type: 'approval.step_assigned',
      title: `طلب ${request.requestNo} بانتظار قرارك (${label})`,
      link: `/requests/${request.requestNo}`,
      priority: request.priority,
      now,
    });
    await enqueueEvent(tx, {
      type: 'approval.step_assigned',
      idempotencyKey: `approval.step_assigned:${step.id}`,
      correlationId,
      priority: request.priority === 'URGENT' ? 'urgent' : 'normal',
      recipients: await recipientsFor(tx, approverIds, 'approver'),
      links: { primary: link },
      data: {
        request_no: request.requestNo,
        title: request.title,
        total_amount: amount,
        step_label: label,
        priority: request.priority,
        acting_for: null,
      },
      occurredAt: now,
    });
  }
  if (blockedReason !== null) {
    // §6.5 / ND-02: never skipped; Senior Management (and Finance for a supplier issue) is told.
    const watchers = await usersWithRole(
      tx,
      blockedReason === 'SUPPLIER_SUSPENDED'
        ? ['SENIOR_MANAGEMENT', 'FINANCE_MANAGER']
        : ['SENIOR_MANAGEMENT'],
    );
    const alerted = [...new Set([...watchers, request.requesterId])];
    await notifyUsers(tx, alerted, {
      type: 'request.blocked',
      title:
        blockedReason === 'SUPPLIER_SUSPENDED'
          ? `الطلب ${request.requestNo} متوقف: المورد موقوف`
          : `الطلب ${request.requestNo} متوقف: لا يوجد معتمد مؤهل لمرحلة ${label}`,
      link: `/requests/${request.requestNo}`,
      priority: 'URGENT',
      now,
    });
    await enqueueEvent(tx, {
      type: 'request.blocked',
      idempotencyKey: `request.blocked:${step.id}:${blockedReason}`,
      correlationId,
      priority: 'urgent',
      recipients: await recipientsFor(tx, alerted, 'watcher'),
      links: { primary: link },
      data: { request_no: request.requestNo, block_reason: blockedReason },
      occurredAt: now,
    });
  }
};

// ------------------------------------------------------------------------------------------------
// Submit (§6.3)
// ------------------------------------------------------------------------------------------------

const violation = (path: string, message: string) => ({ path, message });

export const submitRequest = async (
  deps: ApprovalDeps,
  actor: AuthSession,
  requestNo: string,
  input: { version: number },
  correlationId: string,
  now: Date,
) =>
  withTransaction(deps.db, async (tx) => {
    const request = await lockRequest(tx, { requestNo });
    ownOrNotFound(request, actor);
    if (request.status !== 'DRAFT' && request.status !== 'REJECTED') {
      throw new AppError('STATE_CONFLICT', 'Only DRAFT or REJECTED requests can be submitted.');
    }
    assertVersion(request, input.version);

    const issues: { path: string; message: string }[] = [];
    if (request.supplier.status !== 'ACTIVE') {
      issues.push(violation('supplierId', 'المورد يجب أن يكون معتمدًا ونشطًا.'));
    }
    if (request.project.status !== 'ACTIVE') {
      issues.push(violation('projectId', 'المشروع مؤرشف.'));
    }
    if (request.items.length === 0 || request.totalAmount.lte(0)) {
      issues.push(violation('items', 'يلزم صنف واحد على الأقل وإجمالي أكبر من صفر.'));
    }
    const attachments = await attachmentFactsOf(tx, request.id);
    if (attachments.some((a) => a.status === 'ACTIVE' && a.validationStatus !== 'ACCEPTED')) {
      issues.push(violation('attachments', 'كل المرفقات يجب أن تجتاز فحص الملفات.'));
    }
    const settings = await getSettings(tx, ['CFG-02']);
    const quotes = evaluateQuoteRequirement({
      quoteException: request.quoteException,
      quoteExceptionReason: request.quoteExceptionReason,
      attachments,
      settings,
    });
    for (const v of quotes.violations) {
      issues.push(
        violation(
          v === 'INSUFFICIENT_QUOTATIONS' ? 'attachments' : 'quoteException',
          v === 'INSUFFICIENT_QUOTATIONS'
            ? `يلزم ${String(quotes.requiredQuotations)} عروض أسعار مقبولة (الموجود ${String(quotes.usableQuotations)})، أو استثناء مكتمل.`
            : v === 'EXCEPTION_JUSTIFICATION_REQUIRED'
              ? 'الاستثناء يتطلب مبررًا مكتوبًا.'
              : 'الاستثناء يتطلب مستندًا داعمًا مرفقًا.',
        ),
      );
    }
    const budget = evaluateBudgetDeclaration({
      budgetExceeded: request.budgetExceeded,
      budgetReason: request.budgetReason,
    });
    for (const v of budget.violations) {
      issues.push(
        violation(
          v === 'BUDGET_ANSWER_REQUIRED' ? 'budgetExceeded' : 'budgetReason',
          v === 'BUDGET_ANSWER_REQUIRED'
            ? 'أجب عن سؤال تجاوز الميزانية.'
            : 'تجاوز الميزانية يتطلب سببًا.',
        ),
      );
    }
    if (issues.length > 0) {
      throw new AppError('RULE_VIOLATION', 'The request cannot be submitted yet.', issues);
    }

    const amount = money(request.totalAmount);
    const chain = determineApprovalChain({
      totalAmount: amount,
      budgetExceeded: request.budgetExceeded === true,
      policy: ACTIVE_POLICY_VERSION,
    });
    const last = await tx.approvalCycle.findFirst({
      where: { requestId: request.id },
      orderBy: { cycleNo: 'desc' },
      select: { cycleNo: true },
    });
    const cycleNo = (last?.cycleNo ?? 0) + 1;
    const files = await tx.attachment.findMany({
      where: { requestId: request.id, status: 'ACTIVE' },
      select: { id: true, category: true, sha256: true, originalName: true },
      orderBy: { createdAt: 'asc' },
    });
    const newVersion = request.version + 1;
    const cycle = await tx.approvalCycle.create({
      data: {
        requestId: request.id,
        cycleNo,
        policyCode: chain.policyCode,
        policyVersion: chain.policyVersion,
        amountSnapshot: amount,
        requestVersion: newVersion,
        startedAt: now,
        // Full snapshot (§6.3, §7.1): what the approvers decide on.
        requestSnapshot: {
          requestNo: request.requestNo,
          title: request.title,
          purpose: request.purpose,
          projectId: request.projectId,
          departmentId: request.departmentId,
          supplier: request.supplierSnapshot,
          items: request.items.map((i) => ({
            lineNo: i.lineNo,
            description: i.description,
            quantity: i.quantity.toFixed(3),
            unit: i.unit,
            unitPrice: money(i.unitPrice),
            lineTotal: money(i.lineTotal),
          })),
          totalAmount: amount,
          requestedPriority: request.requestedPriority,
          urgencyReason: request.urgencyReason,
          budgetExceeded: request.budgetExceeded === true,
          budgetReason: request.budgetReason,
          quoteException: request.quoteException,
          quoteExceptionReason: request.quoteExceptionReason,
          attachments: files.map((f) => ({
            id: f.id,
            category: f.category,
            sha256: f.sha256,
            name: f.originalName,
          })),
          chain: chain.steps.map((s) => s.requiredAuthority),
        },
        steps: {
          create: buildCycleSteps(chain.steps).map((s) => ({
            stepOrder: s.stepOrder,
            stage: s.stage ?? s.stepOrder,
            requiredAuthority: s.requiredAuthority,
            status: 'WAITING' as const,
          })),
        },
      },
      include: { steps: { orderBy: { stepOrder: 'asc' } } },
    });
    await tx.purchaseRequest.update({
      where: { id: request.id },
      data: {
        status: 'PENDING_APPROVAL',
        version: newVersion,
        // The PM decides the effective priority within its step (ND-03); a new cycle starts again
        // from the requester's proposal.
        priority: request.requestedPriority,
      },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: cycleNo === 1 ? 'request.submitted' : 'request.resubmitted',
      entityType: 'purchase_request',
      entityId: request.id,
      changes: {
        status: { from: request.status, to: 'PENDING_APPROVAL' },
        cycle_no: cycleNo,
        cycle_id: cycle.id,
        chain: chain.steps.map((s) => s.requiredAuthority),
        policy: `${chain.policyCode} ${chain.policyVersion}`,
        amount,
      },
      correlationId,
      occurredAt: now,
    });
    const link = appUrl(deps.config.APP_ORIGINS, `/requests/${request.requestNo}`);
    await enqueueEvent(tx, {
      type: 'request.submitted',
      idempotencyKey: `request.submitted:${cycle.id}`,
      correlationId,
      recipients: await recipientsFor(tx, [request.requesterId], 'requester'),
      links: { primary: link },
      data: {
        request_no: request.requestNo,
        title: request.title,
        project_name: request.project.name,
        total_amount: amount,
        chain: chain.steps.map((s) => s.requiredAuthority),
        priority: request.requestedPriority,
      },
      occurredAt: now,
    });
    if (cycleNo > 1) {
      const previous = await tx.approvalStep.findMany({
        where: {
          cycle: { requestId: request.id, cycleNo: cycleNo - 1 },
          decidedById: { not: null },
        },
        select: { decidedById: true },
      });
      const deciders = previous.flatMap((s) => (s.decidedById ? [s.decidedById] : []));
      if (deciders.length > 0) {
        await enqueueEvent(tx, {
          type: 'request.resubmitted',
          idempotencyKey: `request.resubmitted:${cycle.id}`,
          correlationId,
          recipients: await recipientsFor(tx, deciders, 'previous_approver'),
          links: { primary: link },
          data: { request_no: request.requestNo, cycle_no: cycleNo },
          occurredAt: now,
        });
      }
    }
    const firstStage = Math.min(...cycle.steps.map((st) => st.stage));
    const fresh = await lockRequest(tx, { id: request.id });
    for (const st of cycle.steps.filter((x) => x.stage === firstStage)) {
      await assignStep(deps, tx, fresh, st, amount, correlationId, now);
    }
    return requestDto(tx, request.id);
  });

// ------------------------------------------------------------------------------------------------
// Decision (§7.4) with OD-1
// ------------------------------------------------------------------------------------------------

const DENIAL_MESSAGES: Record<string, string> = {
  STEP_NOT_PENDING: 'هذه المرحلة ليست بانتظار قرار.',
  SUPPLIER_NOT_ACTIVE: 'المورد موقوف: لا يمكن الاعتماد. الرفض والسحب متاحان.',
  REJECTION_REASON_REQUIRED: 'سبب الرفض إلزامي.',
  BUDGET_ACK_REQUIRED: 'يلزم إقرار صريح بتجاوز الميزانية ضمن قرارك.',
  PRIORITY_DECISION_ONLY_IN_PM_STEP: 'تحديد الأولوية في مرحلة مدير المشروع فقط.',
};

export const decideStep = async (
  deps: ApprovalDeps,
  actor: AuthSession,
  stepId: string,
  input: z.output<typeof StepDecisionRequest>,
  correlationId: string,
  now: Date,
) =>
  withTransaction(deps.db, async (tx) => {
    const stepRef = await tx.approvalStep.findUnique({
      where: { id: stepId },
      select: { cycle: { select: { requestId: true } } },
    });
    if (!stepRef) throw new AppError('NOT_FOUND');
    const request = await lockRequest(tx, { id: stepRef.cycle.requestId });
    const cycle = await activeCycleOf(tx, request.id);
    const step = cycle?.steps.find((s) => s.id === stepId);
    if (!cycle || !step) throw new AppError('STATE_CONFLICT', 'The cycle is closed.');
    assertVersion(request, input.version);

    const amount = money(cycle.amountSnapshot);
    const requesterAnswer = snapshotBudget(cycle.requestSnapshot);
    const correction = input.budgetExceededCorrection;
    if (correction !== undefined && step.requiredAuthority !== 'PM') {
      throw new AppError('RULE_VIOLATION', 'Only the PM step corrects the budget flag.', [
        violation(
          'budgetExceededCorrection',
          'تصحيح وسم تجاوز الميزانية في مرحلة مدير المشروع فقط.',
        ),
      ]);
    }
    const correctedUp = correction === true && !requesterAnswer;
    // The answer that decides this step's acknowledgement: never weaker than any earlier answer.
    const effective = effectiveBudgetExceeded(requesterAnswer, cycle.steps) || correction === true;
    const policy = findPolicyVersion({ code: cycle.policyCode, version: cycle.policyVersion });
    if (!policy) throw new Error(`Unknown policy ${cycle.policyCode} ${cycle.policyVersion}`);
    const chain = determineApprovalChain({
      totalAmount: amount,
      budgetExceeded: effective,
      policy,
    });
    const chainStep = chain.steps.find((s) => s.requiredAuthority === step.requiredAuthority);

    const context = await authorityContext(
      tx,
      {
        requesterId: request.requesterId,
        projectId: request.projectId,
        primaryPmId: request.project.primaryPmId,
        amount,
        authority: step.requiredAuthority,
      },
      now,
    );
    const evaluation = evaluateStepDecision({
      ...context,
      actorId: actor.userId,
      stepStatus: step.status,
      budgetExceptionAckRequired: chainStep?.budgetExceptionAckRequired ?? false,
      supplierStatus: request.supplier.status,
      decision: input.decision,
      comment: input.comment ?? null,
      budgetExceptionAck: input.budgetExceptionAck ?? null,
      priorityDecision: input.priorityDecision ?? null,
    });
    if (!evaluation.allowed) {
      const v = evaluation.violations;
      if (v.includes('SELF_APPROVAL')) {
        throw new AppError('FORBIDDEN', 'Self-approval is not allowed.', [
          violation('decision', 'لا يجوز لمقدم الطلب اعتماد أي مرحلة من طلبه.'),
        ]);
      }
      if (v.includes('NO_AUTHORITY')) throw new AppError('FORBIDDEN');
      if (v.includes('STEP_NOT_PENDING')) throw new AppError('STATE_CONFLICT');
      throw new AppError(
        'RULE_VIOLATION',
        'The decision breaks a rule.',
        v.map((code) => violation('decision', DENIAL_MESSAGES[code] ?? code)),
      );
    }

    // Policy v2.1 joint executive stage: the CEO step and the Deputy CEO step need two different
    // people. Nobody who already decided (or was represented in) the other step of this stage may
    // approve this one, as principal or through a delegation.
    if (input.decision === 'APPROVED') {
      const partners = cycle.steps.filter(
        (other) =>
          other.id !== step.id && other.stage === step.stage && other.status === 'APPROVED',
      );
      const mine = new Set([actor.userId, evaluation.actingForUserId].filter(Boolean));
      const clash = partners.some(
        (other) =>
          (other.decidedById !== null && mine.has(other.decidedById)) ||
          (other.actingForUserId !== null && mine.has(other.actingForUserId)),
      );
      if (clash) {
        throw new AppError('RULE_VIOLATION', 'The joint approval needs two different people.', [
          violation(
            'decision',
            'الاعتماد المشترك يتطلب شخصين مختلفين: لا يعتمد الشخص نفسه مرحلتي الرئيس التنفيذي ونائبه.',
          ),
        ]);
      }
    }

    // OD-1 (option B): ADD the steps the corrected answer requires; never remove one.
    const added: Authority[] = [];
    if (correctedUp) {
      const present = new Set(cycle.steps.map((s) => s.requiredAuthority));
      let order = Math.max(...cycle.steps.map((s) => s.stepOrder));
      for (const required of chain.steps) {
        if (present.has(required.requiredAuthority)) continue;
        order += 1;
        await tx.approvalStep.create({
          data: {
            cycleId: cycle.id,
            stepOrder: order,
            stage: required.stage,
            requiredAuthority: required.requiredAuthority,
            status: 'WAITING',
            addedByCorrection: true,
          },
        });
        added.push(required.requiredAuthority);
      }
    }
    const steps = await tx.approvalStep.findMany({
      where: { cycleId: cycle.id },
      orderBy: { stepOrder: 'asc' },
    });
    const outcome = applyStepDecision({
      steps: steps.map((s) => ({
        stepOrder: s.stepOrder,
        stage: s.stage,
        requiredAuthority: s.requiredAuthority,
        status: s.status,
      })),
      decision: input.decision,
      stepOrder: step.stepOrder,
    });

    // Steps first (the cycle is still ACTIVE for the trigger), then the cycle, then the request.
    for (const s of steps) {
      const next = outcome.steps.find((o) => o.stepOrder === s.stepOrder);
      if (!next || s.id === step.id || next.status === s.status) continue;
      if (next.status === 'PENDING') continue; // assigned below (assignedAt, eligibility)
      await tx.approvalStep.update({ where: { id: s.id }, data: { status: next.status } });
    }
    await tx.approvalStep.update({
      where: { id: step.id },
      data: {
        status: input.decision === 'APPROVED' ? 'APPROVED' : 'REJECTED',
        decision: input.decision,
        decidedById: actor.userId,
        actingForUserId: evaluation.actingForUserId,
        delegationId: evaluation.delegationId,
        comment: input.comment ?? null,
        priorityDecision: input.priorityDecision ?? null,
        budgetExceptionAck: input.budgetExceptionAck ?? null,
        budgetFlagCorrection: correction ?? null,
        blockedReason: null,
        decidedAt: now,
      },
    });
    const closed = outcome.cycleStatus !== 'ACTIVE';
    if (closed) {
      await tx.approvalCycle.update({
        where: { id: cycle.id },
        data: { status: outcome.cycleStatus, closedAt: now },
      });
    }
    const priority = input.priorityDecision ?? request.priority;
    await tx.purchaseRequest.update({
      where: { id: request.id },
      data: { status: outcome.requestStatus, version: { increment: 1 }, priority },
    });

    await writeAudit(tx, {
      actor:
        evaluation.capacity === 'DELEGATE'
          ? { type: 'DELEGATE', userId: actor.userId, delegationId: evaluation.delegationId }
          : { type: 'PRINCIPAL', userId: actor.userId },
      action: input.decision === 'APPROVED' ? 'approval.step_approved' : 'approval.step_rejected',
      entityType: 'approval_step',
      entityId: step.id,
      changes: {
        request_id: request.id,
        cycle_no: cycle.cycleNo,
        authority: step.requiredAuthority,
        capacity: evaluation.capacity,
        acting_for_user_id: evaluation.actingForUserId,
        reason: input.comment ?? null,
        budget_exception_ack: input.budgetExceptionAck ?? null,
        priority_decision: input.priorityDecision ?? null,
        request_status: { from: request.status, to: outcome.requestStatus },
      },
      correlationId,
      occurredAt: now,
    });
    const link = appUrl(deps.config.APP_ORIGINS, `/requests/${request.requestNo}`);
    if (correction !== undefined && correction !== requesterAnswer) {
      await writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: actor.userId },
        action: 'approval.budget_flag_corrected',
        entityType: 'approval_cycle',
        entityId: cycle.id,
        changes: {
          request_id: request.id,
          from: requesterAnswer,
          to: correction,
          steps_added: added,
          rule: 'OD-1 option B: add-only, never remove a required step',
        },
        correlationId,
        occurredAt: now,
      });
      const watchers = correctedUp ? await usersWithRole(tx, ['FINANCE_MANAGER']) : [];
      await notifyUsers(tx, [request.requesterId, ...watchers], {
        type: 'approval.budget_flag_corrected',
        title: correctedUp
          ? `صحّح مدير المشروع وسم تجاوز الميزانية للطلب ${request.requestNo}: أُضيفت مراحل ${added.map((a) => STEP_LABELS[a]).join(' و') || 'لا شيء'}`
          : `سُجّل تصحيح مدير المشروع لوسم الميزانية للطلب ${request.requestNo} دون حذف أي مرحلة`,
        link: `/requests/${request.requestNo}`,
        now,
      });
    }

    if (outcome.nextStepOrders.length > 0) {
      const fresh = await lockRequest(tx, { id: request.id });
      for (const order of outcome.nextStepOrders) {
        const nextStep = steps.find((s) => s.stepOrder === order);
        if (!nextStep) throw new Error('next step missing');
        await assignStep(deps, tx, fresh, nextStep, amount, correlationId, now);
      }
    } else if (outcome.cycleStatus === 'ACTIVE') {
      // Joint stage: the other executive approval is still pending; nothing to start or announce.
    } else if (outcome.requestStatus === 'APPROVED') {
      await notifyUsers(tx, [request.requesterId], {
        type: 'request.approved',
        title: `اعتُمد الطلب ${request.requestNo}`,
        link: `/requests/${request.requestNo}`,
        now,
      });
      await enqueueEvent(tx, {
        type: 'request.approved',
        idempotencyKey: `request.approved:${cycle.id}`,
        correlationId,
        recipients: await recipientsFor(tx, [request.requesterId], 'requester'),
        links: { primary: link },
        data: { request_no: request.requestNo, title: request.title },
        occurredAt: now,
      });
    } else {
      await notifyUsers(tx, [request.requesterId], {
        type: 'request.rejected',
        title: `رُفض الطلب ${request.requestNo}`,
        link: `/requests/${request.requestNo}`,
        now,
      });
      await enqueueEvent(tx, {
        type: 'request.rejected',
        idempotencyKey: `request.rejected:${cycle.id}`,
        correlationId,
        recipients: await recipientsFor(tx, [request.requesterId], 'requester'),
        links: { primary: link },
        data: {
          request_no: request.requestNo,
          title: request.title,
          step_label: STEP_LABELS[step.requiredAuthority],
          reason: input.comment ?? '',
        },
        occurredAt: now,
      });
    }
    return cycleDto(tx, cycle.id);
  });

// ------------------------------------------------------------------------------------------------
// Withdraw and cancel
// ------------------------------------------------------------------------------------------------

const pendingApproverIds = async (tx: Tx, request: LockedRequest, now: Date) => {
  const cycle = await activeCycleOf(tx, request.id);
  if (!cycle) return [];
  const ids = new Set<string>();
  for (const pending of cycle.steps.filter((s) => s.status === 'PENDING')) {
    const eligible = determineEligibleApprovers(
      await authorityContext(
        tx,
        {
          requesterId: request.requesterId,
          projectId: request.projectId,
          primaryPmId: request.project.primaryPmId,
          amount: money(cycle.amountSnapshot),
          authority: pending.requiredAuthority,
        },
        now,
      ),
    );
    for (const c of eligible.eligible) ids.add(c.userId);
  }
  return [...ids];
};

const closeCycle = async (
  tx: Tx,
  requestId: string,
  closeAs: 'WITHDRAWN' | 'CANCELLED',
  now: Date,
) => {
  const cycle = await activeCycleOf(tx, requestId);
  if (!cycle) throw new AppError('STATE_CONFLICT');
  const result = closeActiveCycle({
    steps: cycle.steps.map((s) => ({
      stepOrder: s.stepOrder,
      requiredAuthority: s.requiredAuthority,
      status: s.status,
    })),
    closeAs,
  });
  for (const s of cycle.steps) {
    const next = result.steps.find((o) => o.stepOrder === s.stepOrder);
    if (next && next.status !== s.status) {
      await tx.approvalStep.update({ where: { id: s.id }, data: { status: next.status } });
    }
  }
  await tx.approvalCycle.update({
    where: { id: cycle.id },
    data: { status: result.cycleStatus, closedAt: now },
  });
  return cycle;
};

export const withdrawRequest = async (
  deps: ApprovalDeps,
  actor: AuthSession,
  requestNo: string,
  input: { version: number },
  correlationId: string,
  now: Date,
) =>
  withTransaction(deps.db, async (tx) => {
    const request = await lockRequest(tx, { requestNo });
    ownOrNotFound(request, actor);
    if (request.status !== 'PENDING_APPROVAL') throw new AppError('STATE_CONFLICT');
    assertVersion(request, input.version);
    const approvers = await pendingApproverIds(tx, request, now);
    const cycle = await closeCycle(tx, request.id, 'WITHDRAWN', now);
    await tx.purchaseRequest.update({
      where: { id: request.id },
      data: { status: 'DRAFT', version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'request.withdrawn',
      entityType: 'purchase_request',
      entityId: request.id,
      changes: { status: { from: 'PENDING_APPROVAL', to: 'DRAFT' }, cycle_no: cycle.cycleNo },
      correlationId,
      occurredAt: now,
    });
    if (approvers.length > 0) {
      await notifyUsers(tx, approvers, {
        type: 'request.withdrawn',
        title: `سحب مقدم الطلب الطلب ${request.requestNo} للتعديل`,
        link: `/requests/${request.requestNo}`,
        now,
      });
      await enqueueEvent(tx, {
        type: 'request.withdrawn',
        idempotencyKey: `request.withdrawn:${cycle.id}`,
        correlationId,
        recipients: await recipientsFor(tx, approvers, 'approver'),
        links: { primary: appUrl(deps.config.APP_ORIGINS, `/requests/${request.requestNo}`) },
        data: {
          request_no: request.requestNo,
          title: request.title,
          cancelled_after_approval: false,
          reason: null,
        },
        occurredAt: now,
      });
    }
    return requestDto(tx, request.id);
  });

const announceCancel = async (
  deps: ApprovalDeps,
  tx: Tx,
  request: LockedRequest,
  recipients: readonly string[],
  afterApproval: boolean,
  reason: string,
  key: string,
  correlationId: string,
  now: Date,
) => {
  const ids = [...new Set(recipients)];
  if (ids.length === 0) return;
  await notifyUsers(tx, ids, {
    type: 'request.cancelled',
    title: `أُلغي الطلب ${request.requestNo}${afterApproval ? ' بعد اعتماده' : ''}`,
    link: `/requests/${request.requestNo}`,
    now,
  });
  await enqueueEvent(tx, {
    type: 'request.cancelled',
    idempotencyKey: key,
    correlationId,
    recipients: await recipientsFor(tx, ids, 'party'),
    links: { primary: appUrl(deps.config.APP_ORIGINS, `/requests/${request.requestNo}`) },
    data: {
      request_no: request.requestNo,
      title: request.title,
      cancelled_after_approval: afterApproval,
      reason,
    },
    occurredAt: now,
  });
};

export const cancelPending = async (
  deps: ApprovalDeps,
  actor: AuthSession,
  requestNo: string,
  input: { version: number; reason: string },
  correlationId: string,
  now: Date,
) =>
  withTransaction(deps.db, async (tx) => {
    const request = await lockRequest(tx, { requestNo });
    ownOrNotFound(request, actor);
    if (request.status !== 'PENDING_APPROVAL') throw new AppError('STATE_CONFLICT');
    assertVersion(request, input.version);
    const approvers = await pendingApproverIds(tx, request, now);
    const cycle = await closeCycle(tx, request.id, 'CANCELLED', now);
    await tx.purchaseRequest.update({
      where: { id: request.id },
      data: {
        status: 'CANCELLED',
        cancelReason: input.reason,
        cancelledById: actor.userId,
        cancelledAt: now,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'request.cancelled',
      entityType: 'purchase_request',
      entityId: request.id,
      changes: {
        status: { from: 'PENDING_APPROVAL', to: 'CANCELLED' },
        cycle_no: cycle.cycleNo,
        reason: input.reason,
      },
      correlationId,
      occurredAt: now,
    });
    await announceCancel(
      deps,
      tx,
      request,
      approvers,
      false,
      input.reason,
      `request.cancelled:${cycle.id}`,
      correlationId,
      now,
    );
    return requestDto(tx, request.id);
  });

/** Post-approval cancel (D-10, ND-01): FINANCE_MANAGER or SENIOR_MANAGEMENT, reason, step-up. */
export const cancelApproved = async (
  deps: ApprovalDeps,
  actor: AuthSession,
  requestNo: string,
  input: { version: number; reason: string },
  correlationId: string,
  now: Date,
) =>
  withTransaction(deps.db, async (tx) => {
    const request = await lockRequest(tx, { requestNo });
    if (request.status !== 'APPROVED') throw new AppError('STATE_CONFLICT');
    assertVersion(request, input.version);
    await tx.purchaseRequest.update({
      where: { id: request.id },
      data: {
        status: 'CANCELLED',
        cancelReason: input.reason,
        cancelledById: actor.userId,
        cancelledAt: now,
        cancelledAfterApproval: true,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'request.cancelled_after_approval',
      entityType: 'purchase_request',
      entityId: request.id,
      changes: { status: { from: 'APPROVED', to: 'CANCELLED' }, reason: input.reason },
      correlationId,
      occurredAt: now,
    });
    const approvers = (
      await tx.approvalStep.findMany({
        where: { cycle: { requestId: request.id, status: 'APPROVED' }, decidedById: { not: null } },
        select: { decidedById: true },
      })
    ).flatMap((s) => (s.decidedById ? [s.decidedById] : []));
    await announceCancel(
      deps,
      tx,
      request,
      [request.requesterId, ...approvers].filter((id) => id !== actor.userId),
      true,
      input.reason,
      `request.cancelled_after_approval:${request.id}`,
      correlationId,
      now,
    );
    return requestDto(tx, request.id);
  });

// ------------------------------------------------------------------------------------------------
// Reading: timeline and inbox
// ------------------------------------------------------------------------------------------------

type CycleRow = NonNullable<Awaited<ReturnType<typeof loadCycle>>>;
const loadCycle = (db: Db | Tx, id: string) =>
  db.approvalCycle.findUnique({
    where: { id },
    include: { steps: { orderBy: { stepOrder: 'asc' } } },
  });

const toCycleDto = (c: CycleRow): z.input<typeof ApprovalCycleDto> => ({
  id: c.id,
  cycleNo: c.cycleNo,
  status: c.status,
  policyCode: c.policyCode,
  policyVersion: c.policyVersion,
  amountSnapshot: money(c.amountSnapshot),
  requestVersion: c.requestVersion,
  startedAt: c.startedAt.toISOString(),
  closedAt: c.closedAt?.toISOString() ?? null,
  steps: c.steps.map((s) => ({
    id: s.id,
    stepOrder: s.stepOrder,
    stage: s.stage,
    requiredAuthority: s.requiredAuthority,
    status: s.status,
    decidedBy: s.decidedById,
    actingForUserId: s.actingForUserId,
    delegationId: s.delegationId,
    decision: s.decision,
    comment: s.comment,
    priorityDecision: s.priorityDecision,
    budgetExceptionAck: s.budgetExceptionAck,
    budgetFlagCorrection: s.budgetFlagCorrection,
    addedByCorrection: s.addedByCorrection,
    blockedReason: s.blockedReason,
    assignedAt: s.assignedAt?.toISOString() ?? null,
    decidedAt: s.decidedAt?.toISOString() ?? null,
  })),
});

const cycleDto = async (tx: Tx, id: string) => {
  const row = await loadCycle(tx, id);
  if (!row) throw new Error('cycle missing');
  return toCycleDto(row);
};

export const requestTimeline = async (db: Db, actor: AuthSession, requestNo: string) => {
  const request = await db.purchaseRequest.findFirst({
    where: { AND: [{ requestNo }, await readableWhere(db, actor)] },
    select: { id: true, requestNo: true },
  });
  if (!request) throw new AppError('NOT_FOUND');
  const cycles = await db.approvalCycle.findMany({
    where: { requestId: request.id },
    include: { steps: { orderBy: { stepOrder: 'asc' } } },
    orderBy: { cycleNo: 'asc' },
  });
  return { requestNo: request.requestNo, cycles: cycles.map(toCycleDto) };
};

/** Steps the actor may decide right now, as principal or delegate (§7.3), by priority (D-12). */
export const approvalInbox = async (db: Db, actor: AuthSession, now: Date) => {
  const pending = await db.approvalStep.findMany({
    where: { status: 'PENDING', cycle: { status: 'ACTIVE' } },
    include: {
      cycle: {
        select: {
          amountSnapshot: true,
          requestSnapshot: true,
          request: {
            select: {
              requestNo: true,
              title: true,
              requesterId: true,
              projectId: true,
              priority: true,
              quoteException: true,
              project: { select: { primaryPmId: true } },
              supplier: { select: { status: true } },
            },
          },
        },
      },
    },
  });
  const items: z.input<typeof InboxItem>[] = [];
  for (const step of pending) {
    const r = step.cycle.request;
    if (r.requesterId === actor.userId) continue;
    const capacity = resolveDecisionCapacity({
      ...(await authorityContext(
        db,
        {
          requesterId: r.requesterId,
          projectId: r.projectId,
          primaryPmId: r.project.primaryPmId,
          amount: money(step.cycle.amountSnapshot),
          authority: step.requiredAuthority,
        },
        now,
      )),
      actorId: actor.userId,
    });
    if (!capacity.allowed) continue;
    const blocked = r.supplier.status !== 'ACTIVE' ? 'SUPPLIER_SUSPENDED' : null;
    const badges: z.input<typeof InboxItem>['badges'] = [];
    if (r.priority === 'URGENT') badges.push('URGENT');
    if (r.quoteException !== 'NONE') badges.push('QUOTE_EXCEPTION');
    if (snapshotBudget(step.cycle.requestSnapshot)) badges.push('BUDGET_EXCEEDED');
    if (blocked) badges.push('BLOCKED');
    if (capacity.capacity === 'DELEGATE') badges.push('ACTING_FOR');
    items.push({
      stepId: step.id,
      requestNo: r.requestNo,
      title: r.title,
      totalAmount: money(step.cycle.amountSnapshot),
      priority: r.priority,
      requiredAuthority: step.requiredAuthority,
      waitingSince: (step.assignedAt ?? now).toISOString(),
      actingFor: capacity.actingForUserId,
      blockedReason: blocked,
      badges,
    });
  }
  return { items: sortByPriority(items) };
};
