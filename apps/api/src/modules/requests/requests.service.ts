// Purchase requests as drafts (B1, §6.1–§6.4; D-01, D-04, D-08, D-09, D-12, D-22, ND-03, ND-30).
//
// - A requester creates a draft in a project in its scope, with an active department and an
//   ACTIVE supplier; the number PR-YYYY-NNNNN is reserved at once and never changes.
// - The server computes every line total and the request total (the client can't send them).
// - Editing is allowed in DRAFT and REJECTED only, by the requester, with an optimistic version
//   check; the supplier snapshot is refreshed on every save (D-22). Project and department are
//   immutable (DB trigger); moving means cancel + new request (D-08, D-09).
// - Cancel (DRAFT/REJECTED) needs a reason. "New request from this one" creates a DRAFT linked by
//   supersedes (D-04). Submission, withdrawal and cancelling a pending request are C1's.
// - Lists are scoped (requests.read: own / project / all / operational) and ordered by priority,
//   then the oldest first (D-12).
import type {
  CreateDraftRequest,
  PurchaseRequestDto,
  RequestListQuery,
  UpdateDraftRequest,
} from '@naqsh/contracts';
import { isRequestEditable } from '@naqsh/policy';
import type { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type Db,
  resolveProjectScope,
  type Tx,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import { lineTotal, normalizeQuantity, sumMoney } from './money.js';

const INCLUDE = {
  items: { orderBy: { lineNo: 'asc' as const } },
  supersedes: { select: { requestNo: true } },
} as const;

type RequestRow = NonNullable<Awaited<ReturnType<typeof loadByNo>>>;

const loadByNo = (db: Db | Tx, requestNo: string) =>
  db.purchaseRequest.findUnique({ where: { requestNo }, include: INCLUDE });

const money = (value: { toFixed(digits: number): string }) => value.toFixed(2);

export const toRequestDto = (row: RequestRow): z.input<typeof PurchaseRequestDto> => ({
  id: row.id,
  requestNo: row.requestNo,
  projectId: row.projectId,
  departmentId: row.departmentId,
  requesterId: row.requesterId,
  supplier: row.supplierSnapshot as z.input<typeof PurchaseRequestDto>['supplier'],
  title: row.title,
  purpose: row.purpose,
  totalAmount: money(row.totalAmount),
  status: row.status,
  version: row.version,
  requestedPriority: row.requestedPriority,
  priority: row.priority,
  urgencyReason: row.urgencyReason,
  budgetExceeded: row.budgetExceeded,
  budgetReason: row.budgetReason,
  quoteException: row.quoteException,
  quoteExceptionReason: row.quoteExceptionReason,
  supersedesRequestNo: row.supersedes?.requestNo ?? null,
  cancelledAfterApproval: row.cancelledAfterApproval,
  items: row.items.map((item) => ({
    lineNo: item.lineNo,
    description: item.description,
    quantity: item.quantity.toFixed(3),
    unit: item.unit,
    unitPrice: money(item.unitPrice),
    lineTotal: money(item.lineTotal),
  })),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

// ------------------------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------------------------

/** PR-YYYY-NNNNN (ND-30): the year of creation in Riyadh time, NNNNN from the DB sequence. */
const reserveRequestNo = async (tx: Tx, now: Date): Promise<string> => {
  const rows = await tx.$queryRaw<
    { n: number }[]
  >`SELECT nextval('purchase_request_no_seq')::int AS n`;
  const n = rows[0]?.n;
  if (n === undefined) throw new Error('Could not reserve a request number');
  const year = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
  }).format(now);
  return `PR-${year}-${String(n).padStart(5, '0')}`;
};

const activeSupplierSnapshot = async (tx: Tx, supplierId: string, now: Date) => {
  const supplier = await tx.supplier.findUnique({ where: { id: supplierId } });
  if (supplier?.status !== 'ACTIVE') {
    throw new AppError('RULE_VIOLATION', 'The supplier must be approved and active.', [
      { path: 'supplierId', message: 'المورد يجب أن يكون معتمدًا ونشطًا.' },
    ]);
  }
  return {
    id: supplier.id,
    name: supplier.name,
    crNumber: supplier.crNumber,
    vatNumber: supplier.vatNumber,
    capturedAt: now.toISOString(),
  };
};

const computeItems = (items: z.output<typeof CreateDraftRequest>['items']) => {
  const lines = items.map((item, index) => ({
    lineNo: index + 1,
    description: item.description,
    quantity: normalizeQuantity(item.quantity),
    unit: item.unit,
    unitPrice: item.unitPrice,
    lineTotal: lineTotal(item.quantity, item.unitPrice),
  }));
  return { lines, total: sumMoney(lines.map((line) => line.lineTotal)) };
};

const draftData = (
  input: z.output<typeof CreateDraftRequest> | z.output<typeof UpdateDraftRequest>,
) => ({
  title: input.title,
  purpose: input.purpose ?? null,
  requestedPriority: input.requestedPriority,
  // The effective priority starts as the requester's proposal; the PM decides within its step (C1).
  priority: input.requestedPriority,
  urgencyReason: input.requestedPriority === 'URGENT' ? (input.urgencyReason ?? null) : null,
  budgetExceeded: input.budgetExceeded ?? null,
  budgetReason: input.budgetExceeded === true ? (input.budgetReason ?? null) : null,
  quoteException: input.quoteException,
  quoteExceptionReason:
    input.quoteException === 'NONE' ? null : (input.quoteExceptionReason ?? null),
});

/** Locks the request row and returns it (NOT_FOUND when missing or out of the caller's own scope). */
const lockOwnRequest = async (tx: Tx, actor: AuthSession, requestNo: string) => {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM purchase_requests WHERE request_no = ${requestNo} FOR UPDATE`;
  const row = locked.length === 0 ? null : await loadByNo(tx, requestNo);
  // Only the requester manages its request (requests.manage_own, condition "only the requester").
  if (row?.requesterId !== actor.userId) throw new AppError('NOT_FOUND');
  return row;
};

const assertEditable = (row: RequestRow, version: number) => {
  if (!isRequestEditable(row.status)) {
    throw new AppError('STATE_CONFLICT', 'Only DRAFT or REJECTED requests can be changed.');
  }
  if (row.version !== version) throw new AppError('VERSION_CONFLICT');
};

const assertCanCreateIn = async (tx: Tx, actor: AuthSession, projectId: string) => {
  const project = await tx.project.findUnique({ where: { id: projectId } });
  const scope = await resolveProjectScope(tx, actor, 'requests.create');
  if (!project || !scope.granted || !(scope.allProjects || scope.projectIds.includes(projectId))) {
    throw new AppError('RULE_VIOLATION', 'You can only create requests in your own projects.', [
      { path: 'projectId', message: 'اختر مشروعًا أنت عضو فيه.' },
    ]);
  }
  if (project.status !== 'ACTIVE') {
    throw new AppError('RULE_VIOLATION', 'The project is archived.', [
      { path: 'projectId', message: 'المشروع مؤرشف.' },
    ]);
  }
};

// ------------------------------------------------------------------------------------------------
// Commands
// ------------------------------------------------------------------------------------------------

export const createDraft = async (
  db: Db,
  actor: AuthSession,
  input: z.output<typeof CreateDraftRequest>,
  correlationId: string,
  now: Date,
  supersedesRequestId: string | null = null,
) =>
  withTransaction(db, async (tx) => {
    await assertCanCreateIn(tx, actor, input.projectId);
    const department = await tx.department.findUnique({ where: { id: input.departmentId } });
    if (!department?.isActive) {
      throw new AppError('RULE_VIOLATION', 'The department is not active.', [
        { path: 'departmentId', message: 'اختر قسمًا نشطًا.' },
      ]);
    }
    const snapshot = await activeSupplierSnapshot(tx, input.supplierId, now);
    const { lines, total } = computeItems(input.items);
    const requestNo = await reserveRequestNo(tx, now);
    const created = await tx.purchaseRequest.create({
      data: {
        requestNo,
        projectId: input.projectId,
        departmentId: input.departmentId,
        requesterId: actor.userId,
        supplierId: input.supplierId,
        supplierSnapshot: snapshot,
        totalAmount: total,
        supersedesRequestId,
        createdAt: now,
        ...draftData(input),
        items: { create: lines },
      },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'request.created',
      entityType: 'purchase_request',
      entityId: created.id,
      changes: { requestNo, totalAmount: total, items: lines.length, supersedesRequestId },
      correlationId,
      occurredAt: now,
    });
    const row = await loadByNo(tx, requestNo);
    if (!row) throw new Error('created request not found');
    return toRequestDto(row);
  });

export const updateDraft = async (
  db: Db,
  actor: AuthSession,
  requestNo: string,
  input: z.output<typeof UpdateDraftRequest>,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const current = await lockOwnRequest(tx, actor, requestNo);
    assertEditable(current, input.version);
    const snapshot = await activeSupplierSnapshot(tx, input.supplierId, now);
    const { lines, total } = computeItems(input.items);
    await tx.purchaseRequestItem.deleteMany({ where: { requestId: current.id } });
    await tx.purchaseRequest.update({
      where: { id: current.id },
      data: {
        supplierId: input.supplierId,
        supplierSnapshot: snapshot,
        totalAmount: total,
        version: { increment: 1 },
        ...draftData(input),
        items: { create: lines },
      },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'request.updated',
      entityType: 'purchase_request',
      entityId: current.id,
      changes: {
        version: { from: current.version, to: current.version + 1 },
        totalAmount: { from: money(current.totalAmount), to: total },
        ...(current.supplierId === input.supplierId
          ? {}
          : { supplierId: { from: current.supplierId, to: input.supplierId } }),
        items: lines.length,
      },
      correlationId,
      occurredAt: now,
    });
    const row = await loadByNo(tx, requestNo);
    if (!row) throw new Error('updated request not found');
    return toRequestDto(row);
  });

export const cancelDraft = async (
  db: Db,
  actor: AuthSession,
  requestNo: string,
  input: { version: number; reason: string },
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const current = await lockOwnRequest(tx, actor, requestNo);
    // PENDING_APPROVAL is cancelled through C1's cancel-pending (it closes the active cycle).
    assertEditable(current, input.version);
    await tx.purchaseRequest.update({
      where: { id: current.id },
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
      entityId: current.id,
      changes: { status: { from: current.status, to: 'CANCELLED' }, reason: input.reason },
      correlationId,
      occurredAt: now,
    });
    const row = await loadByNo(tx, requestNo);
    if (!row) throw new Error('cancelled request not found');
    return toRequestDto(row);
  });

/**
 * "Create a new request from this one" (D-04): a new DRAFT (new number) copying the content, linked
 * by supersedes. For a request that can no longer be edited: APPROVED, CANCELLED or REJECTED.
 */
export const supersede = async (
  db: Db,
  actor: AuthSession,
  requestNo: string,
  reason: string,
  correlationId: string,
  now: Date,
) => {
  const source = await loadByNo(db, requestNo);
  if (source?.requesterId !== actor.userId) throw new AppError('NOT_FOUND');
  if (!['APPROVED', 'CANCELLED', 'REJECTED'].includes(source.status)) {
    throw new AppError('STATE_CONFLICT', 'Edit the draft directly instead.');
  }
  const created = await createDraft(
    db,
    actor,
    {
      projectId: source.projectId,
      departmentId: source.departmentId,
      supplierId: source.supplierId,
      title: source.title,
      purpose: source.purpose ?? undefined,
      items: source.items.map((item) => ({
        description: item.description,
        quantity: item.quantity.toFixed(3),
        unit: item.unit,
        unitPrice: money(item.unitPrice),
      })),
      requestedPriority: source.requestedPriority,
      urgencyReason: source.urgencyReason ?? undefined,
      budgetExceeded: source.budgetExceeded ?? undefined,
      budgetReason: source.budgetReason ?? undefined,
      quoteException: source.quoteException,
      quoteExceptionReason: source.quoteExceptionReason ?? undefined,
    },
    correlationId,
    now,
    source.id,
  );
  await withTransaction(db, (tx) =>
    writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'request.superseded',
      entityType: 'purchase_request',
      entityId: source.id,
      changes: { supersededBy: created.requestNo, reason },
      correlationId,
      occurredAt: now,
    }),
  );
  return created;
};

// ------------------------------------------------------------------------------------------------
// Queries
// ------------------------------------------------------------------------------------------------

/**
 * Prisma `where` for the requests the actor may read (requests.read scopes). A DRAFT is seen by
 * its requester only (§6.1), whatever the reader's scope.
 */
export const readableWhere = async (db: Db, actor: AuthSession) => {
  const scope = await resolveProjectScope(db, actor, 'requests.read');
  if (!scope.granted) throw new AppError('FORBIDDEN');
  const draftsOwnOnly = {
    OR: [{ status: { not: 'DRAFT' as const } }, { requesterId: actor.userId }],
  };
  if (scope.allProjects) return draftsOwnOnly;
  const or: object[] = [];
  if (scope.projectIds.length > 0) or.push({ projectId: { in: [...scope.projectIds] } });
  if (scope.own) or.push({ requesterId: actor.userId });
  return or.length === 0 ? { id: { in: [] as string[] } } : { AND: [{ OR: or }, draftsOwnOnly] };
};

export const listRequests = async (
  db: Db,
  actor: AuthSession,
  query: z.output<typeof RequestListQuery>,
) => {
  const where = {
    AND: [
      await readableWhere(db, actor),
      query.status ? { status: query.status } : {},
      query.projectId ? { projectId: query.projectId } : {},
    ],
  };
  const [total, rows] = await Promise.all([
    db.purchaseRequest.count({ where }),
    db.purchaseRequest.findMany({
      where,
      include: INCLUDE,
      // D-12: URGENT, NORMAL, LOW (enum order), then the oldest first.
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return { items: rows.map(toRequestDto), page: query.page, pageSize: query.pageSize, total };
};

export const getRequest = async (db: Db, actor: AuthSession, requestNo: string) => {
  const row = await db.purchaseRequest.findFirst({
    where: { AND: [{ requestNo }, await readableWhere(db, actor)] },
    include: INCLUDE,
  });
  // Missing and out-of-scope look the same (no probing of other projects' numbers, §14.1).
  if (!row) throw new AppError('NOT_FOUND');
  return toRequestDto(row);
};
