// Delegations (C2, §7.3, §7.5; D-15, D-16, D-17, D-19, D-20, ND-08, M-02).
//
// - Requested by the delegator, or by an Admin on their behalf; always with the signed document
//   (the same file checks as B2), a start and an end, within CFG-07's maximum duration.
// - The delegator must hold the authority being delegated (D-16): the primary PM of every listed
//   project, or a FINANCE_MANAGER / CEO holder.
// - Approved or rejected by Senior Management who is not the delegate (D-15), step-up MFA; overlap
//   and duration re-checked at approval. Approval records the notification time ("مُبلّغ").
// - Ended early by the delegator or Senior Management with a reason (D-20).
// - Validity is never stored: approvals (C1) evaluate it at each decision (§7.5), so ending early
//   or reaching ends_at removes the authority immediately.
import { createHash, randomUUID } from 'node:crypto';

import type { Authority, CreateDelegationFields, DelegationDto } from '@naqsh/contracts';
import {
  evaluateDelegationApproval,
  evaluateEndDelegationEarly,
  validateDelegation,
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
  type Logger,
  notifyUsers,
  type ObjectStorage,
  type Tx,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import { inspectFile, REJECTION_MESSAGES, sanitizeFileName } from '../attachments/index.js';

export interface DelegationDeps {
  readonly db: Db;
  readonly storage: ObjectStorage;
  readonly logger: Logger;
  readonly config: Pick<Config, 'APP_ORIGINS'>;
}

export interface DocumentUpload {
  readonly fileName: string;
  readonly bytes: Buffer;
}

const AUTHORITY_LABELS: Readonly<Record<Authority, string>> = {
  PM: 'مدير المشروع',
  FINANCE: 'المدير المالي',
  CEO: 'الرئيس التنفيذي',
  DEPUTY_CEO: 'نائب الرئيس التنفيذي',
};

const INCLUDE = { projects: { select: { projectId: true } } } as const;
type Row = NonNullable<Awaited<ReturnType<typeof load>>>;
const load = (db: Db | Tx, id: string) =>
  db.delegation.findUnique({ where: { id }, include: INCLUDE });

const isEffective = (row: Row, now: Date) =>
  row.status === 'APPROVED' && row.startsAt <= now && now < row.endsAt;

export const toDelegationDto = (row: Row, now: Date): z.input<typeof DelegationDto> => ({
  id: row.id,
  delegatorId: row.delegatorId,
  delegateId: row.delegateId,
  authority: row.authority,
  projectIds: row.projects.map((p) => p.projectId),
  maxAmount: row.maxAmount?.toFixed(2) ?? null,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  status: row.status,
  effective: isEffective(row, now),
  approvedBy: row.approvedById,
  approvedAt: row.approvedAt?.toISOString() ?? null,
  notifiedAt: row.notifiedAt?.toISOString() ?? null,
  endedEarlyAt: row.endedEarlyAt?.toISOString() ?? null,
  endedEarlyReason: row.endedEarlyReason,
  documentAttachmentId: row.documentAttachmentId,
});

const factsOf = (row: Row) => ({
  id: row.id,
  delegatorId: row.delegatorId,
  delegateId: row.delegateId,
  authority: row.authority,
  projectIds: row.projects.map((p) => p.projectId),
  maxAmount: row.maxAmount?.toFixed(2) ?? null,
  status: row.status,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
});

const existingFacts = async (tx: Tx, authority: Authority) =>
  (
    await tx.delegation.findMany({ where: { authority, status: 'APPROVED' }, include: INCLUDE })
  ).map(factsOf);

const VIOLATION_MESSAGES: Record<string, string> = {
  SELF_DELEGATION: 'لا يجوز التفويض للنفس.',
  END_NOT_AFTER_START: 'تاريخ النهاية يجب أن يكون بعد البداية.',
  DURATION_EXCEEDS_MAXIMUM: 'مدة التفويض تتجاوز الحد الأقصى المسموح (CFG-07).',
  SIGNED_DOCUMENT_REQUIRED: 'المستند الموقع إلزامي.',
  PM_DELEGATION_REQUIRES_PROJECTS: 'تفويض مدير المشروع يحدد مشاريعه.',
  PROJECTS_ONLY_FOR_PM_DELEGATION: 'المشاريع لتفويض مدير المشروع فقط.',
  OVERLAPS_APPROVED_DELEGATION: 'يتداخل زمنيًا مع تفويض معتمد للصلاحية نفسها.',
  NOT_SENIOR_MANAGEMENT: 'الاعتماد للإدارة العليا.',
  APPROVER_IS_DELEGATE: 'لا يعتمد المفوَّض تفويضه.',
  NOT_DELEGATOR_OR_SENIOR_MANAGEMENT: 'الإنهاء للمفوِّض أو الإدارة العليا.',
  INVALID_STATUS: 'حالة التفويض لا تسمح بهذا الإجراء.',
  ALREADY_EXPIRED: 'انتهى التفويض بالفعل.',
  REASON_REQUIRED: 'السبب إلزامي.',
};
const refuse = (violations: readonly string[]) =>
  new AppError(
    'RULE_VIOLATION',
    'The delegation breaks a rule.',
    violations.map((v) => ({ path: 'delegation', message: VIOLATION_MESSAGES[v] ?? v })),
  );

const recipients = async (
  tx: Tx,
  ids: readonly string[],
  role: string,
): Promise<EventRecipient[]> =>
  (
    await tx.user.findMany({
      where: { id: { in: [...new Set(ids)] }, status: 'ACTIVE' },
      select: { id: true, fullName: true, email: true },
      orderBy: { id: 'asc' },
    })
  ).map((u) => ({ user_id: u.id, name: u.fullName, email: u.email, role_in_event: role }));

const seniorManagement = async (tx: Tx) =>
  (
    await tx.user.findMany({
      where: { status: 'ACTIVE', roles: { some: { role: 'SENIOR_MANAGEMENT' } } },
      select: { id: true },
    })
  ).map((u) => u.id);

/** D-16: the delegator holds the authority now (primary PM of every project, or the role). */
const assertDelegatorHolds = async (
  tx: Tx,
  delegatorId: string,
  authority: Authority,
  projectIds: readonly string[],
) => {
  const user = await tx.user.findUnique({
    where: { id: delegatorId },
    include: { roles: { select: { role: true } } },
  });
  if (user?.status !== 'ACTIVE') throw new AppError('NOT_FOUND');
  const roles = user.roles.map((r) => r.role);
  if (authority === 'FINANCE' && !roles.includes('FINANCE_MANAGER')) throw refuseAuthority();
  if (authority === 'CEO' && !roles.includes('CEO')) throw refuseAuthority();
  if (authority === 'PM') {
    const owned = await tx.project.count({
      where: { id: { in: [...projectIds] }, primaryPmId: delegatorId, status: 'ACTIVE' },
    });
    if (owned !== projectIds.length) throw refuseAuthority();
  }
};
const refuseAuthority = () =>
  new AppError('RULE_VIOLATION', 'The delegator does not hold this authority.', [
    { path: 'authority', message: 'المفوِّض لا يملك هذه الصلاحية (لا يفوَّض ما لا يُملك).' },
  ]);

// ------------------------------------------------------------------------------------------------

export const requestDelegation = async (
  deps: DelegationDeps,
  actor: AuthSession,
  input: z.output<typeof CreateDelegationFields>,
  document: DocumentUpload,
  correlationId: string,
  now: Date,
) => {
  const isAdmin = actor.roles.includes('ADMIN');
  const delegatorId = input.delegatorId ?? actor.userId;
  // Only an Admin files on someone else's behalf; anyone else delegates their own authority.
  if (delegatorId !== actor.userId && !isAdmin) throw new AppError('FORBIDDEN');
  const holdsAuthorityRole = actor.roles.some(
    (r) => r === 'PROJECT_MANAGER' || r === 'FINANCE_MANAGER' || r === 'CEO',
  );
  if (input.delegatorId === undefined && isAdmin && !holdsAuthorityRole) {
    throw new AppError('VALIDATION_FAILED', 'Name the delegator.', [
      { path: 'delegatorId', message: 'حدد المفوِّض الذي يُقدَّم التفويض نيابة عنه.' },
    ]);
  }
  const settings = await getSettings(
    deps.db,
    ['CFG-03.allowed_file_types', 'CFG-03.max_file_size_bytes', 'CFG-07.max_duration_days'],
    deps.logger,
  );
  const inspected = inspectFile({
    name: document.fileName,
    bytes: document.bytes,
    allowedTypes: settings['CFG-03.allowed_file_types'],
    maxBytes: settings['CFG-03.max_file_size_bytes'],
  });
  if (!inspected.ok) {
    deps.logger.warn('delegation document rejected', { reason: inspected.code });
    throw new AppError('VALIDATION_FAILED', 'The file was refused.', [
      { path: 'file', message: REJECTION_MESSAGES[inspected.code] },
    ]);
  }
  const storageKey = `delegations/${randomUUID()}`;
  const sha256 = createHash('sha256').update(document.bytes).digest('hex');
  // Like B2: the bytes go to the private bucket first (no delete operation exists, so a failed
  // transaction leaves at most an unreferenced object, never a delegation without its document).
  await deps.storage.put(storageKey, document.bytes, inspected.mime);

  const created = await withTransaction(deps.db, async (tx) => {
    await assertDelegatorHolds(tx, delegatorId, input.authority, input.projectIds);
    const delegate = await tx.user.findUnique({ where: { id: input.delegateId } });
    if (delegate?.status !== 'ACTIVE') {
      throw new AppError('RULE_VIOLATION', 'The delegate must be an active user.', [
        { path: 'delegateId', message: 'المفوَّض يجب أن يكون مستخدمًا نشطًا.' },
      ]);
    }
    const validation = validateDelegation({
      delegation: {
        id: null,
        delegatorId,
        delegateId: input.delegateId,
        authority: input.authority,
        projectIds: input.projectIds,
        maxAmount: input.maxAmount ?? null,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        hasSignedDocument: true,
      },
      existing: await existingFacts(tx, input.authority),
      settings: { 'CFG-07.max_duration_days': settings['CFG-07.max_duration_days'] },
    });
    if (!validation.valid) throw refuse(validation.violations);

    // The document FK is DEFERRABLE INITIALLY DEFERRED: the delegation names the attachment id
    // first, the attachment row (owned by the delegation) follows in the same transaction.
    const attachmentId = randomUUID();
    const delegation = await tx.delegation.create({
      data: {
        delegatorId,
        delegateId: input.delegateId,
        authority: input.authority,
        startsAt: new Date(input.startsAt),
        endsAt: new Date(input.endsAt),
        maxAmount: input.maxAmount ?? null,
        requestedById: actor.userId,
        notifiedAt: input.notifiedAt ? new Date(input.notifiedAt) : null,
        documentAttachmentId: attachmentId,
        createdAt: now,
        projects: { create: input.projectIds.map((projectId) => ({ projectId })) },
      },
    });
    await tx.attachment.create({
      data: {
        id: attachmentId,
        delegationId: delegation.id,
        category: 'DELEGATION_DOC',
        originalName: sanitizeFileName(document.fileName),
        storageKey,
        detectedMime: inspected.mime,
        sizeBytes: document.bytes.length,
        sha256,
        validationStatus: 'ACCEPTED',
        uploadedById: actor.userId,
        createdAt: now,
      },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'delegation.requested',
      entityType: 'delegation',
      entityId: delegation.id,
      changes: {
        delegator_id: delegatorId,
        delegate_id: input.delegateId,
        authority: input.authority,
        project_ids: input.projectIds,
        max_amount: input.maxAmount ?? null,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        document_sha256: sha256,
        on_behalf: delegatorId !== actor.userId,
      },
      correlationId,
      occurredAt: now,
    });
    await notifyUsers(
      tx,
      (await seniorManagement(tx)).filter((id) => id !== input.delegateId),
      {
        type: 'delegation.requested',
        title: `طلب تفويض صلاحية ${AUTHORITY_LABELS[input.authority]} بانتظار الاعتماد`,
        link: '/delegations',
        now,
      },
    );
    return delegation.id;
  });
  const row = await load(deps.db, created);
  if (!row) throw new Error('delegation missing');
  return toDelegationDto(row, now);
};

const lock = async (tx: Tx, id: string) => {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM delegations WHERE id = ${id}::uuid FOR UPDATE`;
  if (locked.length === 0) throw new AppError('NOT_FOUND');
  const row = await load(tx, id);
  if (!row) throw new AppError('NOT_FOUND');
  return row;
};

export const decideDelegation = async (
  deps: DelegationDeps,
  actor: AuthSession,
  id: string,
  decision: 'APPROVE' | 'REJECT',
  reason: string | undefined,
  correlationId: string,
  now: Date,
) =>
  withTransaction(deps.db, async (tx) => {
    const row = await lock(tx, id);
    const check = evaluateDelegationApproval({
      actor: { userId: actor.userId, roles: [...actor.roles] },
      delegation: factsOf(row),
      decision,
      reason: reason ?? null,
    });
    if (!check.allowed) {
      if (check.violations.includes('APPROVER_IS_DELEGATE')) throw refuse(check.violations);
      if (check.violations.includes('INVALID_STATUS')) throw new AppError('STATE_CONFLICT');
      throw refuse(check.violations);
    }
    if (decision === 'APPROVE') {
      const settings = await getSettings(tx, ['CFG-07.max_duration_days']);
      // Overlap and duration again at approval; the delegator must still hold the authority.
      await assertDelegatorHolds(
        tx,
        row.delegatorId,
        row.authority,
        row.projects.map((p) => p.projectId),
      );
      const validation = validateDelegation({
        // The proposal schema is strict: the facts without `status`, plus the document flag.
        delegation: {
          id: row.id,
          delegatorId: row.delegatorId,
          delegateId: row.delegateId,
          authority: row.authority,
          projectIds: row.projects.map((p) => p.projectId),
          maxAmount: row.maxAmount?.toFixed(2) ?? null,
          startsAt: row.startsAt.toISOString(),
          endsAt: row.endsAt.toISOString(),
          hasSignedDocument: true,
        },
        existing: await existingFacts(tx, row.authority),
        settings,
      });
      if (!validation.valid) throw refuse(validation.violations);
      if (row.endsAt <= now) throw refuse(['ALREADY_EXPIRED']);
    }
    await tx.delegation.update({
      where: { id },
      data:
        decision === 'APPROVE'
          ? { status: 'APPROVED', approvedById: actor.userId, approvedAt: now, notifiedAt: now }
          : { status: 'REJECTED', rejectedReason: reason ?? null },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: decision === 'APPROVE' ? 'delegation.approved' : 'delegation.rejected',
      entityType: 'delegation',
      entityId: id,
      changes: {
        reason: reason ?? null,
        notified_at: decision === 'APPROVE' ? now.toISOString() : null,
      },
      correlationId,
      occurredAt: now,
    });
    const parties = [row.delegatorId, row.delegateId, row.requestedById];
    await notifyUsers(tx, parties, {
      type: decision === 'APPROVE' ? 'delegation.activated' : 'delegation.rejected',
      title:
        decision === 'APPROVE'
          ? `اعتُمد تفويض صلاحية ${AUTHORITY_LABELS[row.authority]}`
          : `رُفض طلب تفويض صلاحية ${AUTHORITY_LABELS[row.authority]}`,
      link: '/delegations',
      now,
    });
    if (decision === 'APPROVE') {
      // §7.5 "الإخطار": the delegator, the delegate and the approvers concerned are told.
      await enqueueEvent(tx, {
        type: 'delegation.activated',
        idempotencyKey: `delegation.activated:${id}`,
        correlationId,
        recipients: await recipients(tx, [row.delegatorId, row.delegateId], 'party'),
        links: { primary: appUrl(deps.config.APP_ORIGINS, '/delegations') },
        data: {
          delegation_id: id,
          authority: row.authority,
          starts_at: row.startsAt.toISOString(),
          ends_at: row.endsAt.toISOString(),
          ended_reason: null,
        },
        occurredAt: now,
      });
    }
    const fresh = await load(tx, id);
    if (!fresh) throw new Error('delegation missing');
    return toDelegationDto(fresh, now);
  });

export const endDelegationEarly = async (
  deps: DelegationDeps,
  actor: AuthSession,
  id: string,
  reason: string,
  correlationId: string,
  now: Date,
) =>
  withTransaction(deps.db, async (tx) => {
    const row = await lock(tx, id);
    const check = evaluateEndDelegationEarly({
      actor: { userId: actor.userId, roles: [...actor.roles] },
      delegation: factsOf(row),
      reason,
      at: now.toISOString(),
    });
    if (!check.allowed) {
      if (check.violations.includes('NOT_DELEGATOR_OR_SENIOR_MANAGEMENT')) {
        throw new AppError('FORBIDDEN');
      }
      throw refuse(check.violations);
    }
    await tx.delegation.update({
      where: { id },
      data: {
        status: 'ENDED_EARLY',
        endedEarlyAt: now,
        endedEarlyById: actor.userId,
        endedEarlyReason: reason,
      },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'delegation.ended_early',
      entityType: 'delegation',
      entityId: id,
      changes: { reason },
      correlationId,
      occurredAt: now,
    });
    await notifyUsers(tx, [row.delegatorId, row.delegateId], {
      type: 'delegation.ended',
      title: `أُنهي تفويض صلاحية ${AUTHORITY_LABELS[row.authority]} مبكرًا`,
      link: '/delegations',
      now,
    });
    await enqueueEvent(tx, {
      type: 'delegation.ended',
      idempotencyKey: `delegation.ended:${id}:ENDED_EARLY`,
      correlationId,
      recipients: await recipients(tx, [row.delegatorId, row.delegateId], 'party'),
      links: { primary: appUrl(deps.config.APP_ORIGINS, '/delegations') },
      data: {
        delegation_id: id,
        authority: row.authority,
        starts_at: row.startsAt.toISOString(),
        ends_at: row.endsAt.toISOString(),
        ended_reason: 'ENDED_EARLY',
      },
      occurredAt: now,
    });
    const fresh = await load(tx, id);
    if (!fresh) throw new Error('delegation missing');
    return toDelegationDto(fresh, now);
  });

/** Delegations the caller may read: parties (and the Admin who filed), or all for SM and Auditor. */
export const listDelegations = async (db: Db, actor: AuthSession, now: Date) => {
  const all = actor.roles.some((r) => r === 'SENIOR_MANAGEMENT' || r === 'AUDITOR');
  const rows = await db.delegation.findMany({
    where: all
      ? {}
      : {
          OR: [
            { delegatorId: actor.userId },
            { delegateId: actor.userId },
            { requestedById: actor.userId },
          ],
        },
    include: INCLUDE,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 200,
  });
  return { items: rows.map((r) => toDelegationDto(r, now)) };
};

/** The signed document, to the parties, SM and Auditor (§8.3). Audited. */
export const delegationDocument = async (
  deps: DelegationDeps,
  actor: AuthSession,
  id: string,
  correlationId: string,
  now: Date,
) => {
  const row = await load(deps.db, id);
  const all = actor.roles.some((r) => r === 'SENIOR_MANAGEMENT' || r === 'AUDITOR');
  const party =
    row &&
    (row.delegatorId === actor.userId ||
      row.delegateId === actor.userId ||
      row.requestedById === actor.userId);
  if (!row || (!all && !party)) throw new AppError('NOT_FOUND');
  const file = await deps.db.attachment.findUniqueOrThrow({
    where: { id: row.documentAttachmentId },
  });
  const object = await deps.storage.get(file.storageKey);
  await withTransaction(deps.db, (tx) =>
    writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'delegation.document_downloaded',
      entityType: 'delegation',
      entityId: id,
      correlationId,
      occurredAt: now,
    }),
  );
  return { file, object };
};
