// Suppliers (A2, §9.1; D-22, D-23, D-24, ND-04).
//
// Lifecycle: Admin enters → PENDING_APPROVAL → Finance Manager approves (ACTIVE) or rejects
// (REJECTED, final). ACTIVE ⇄ SUSPENDED by the Finance Manager or Senior Management, with a reason.
// - Separation of duties: the approver is never the person who entered the supplier (ND-04).
// - Editing an approved supplier never changes request snapshots (they are copies, B1/C1); a
//   change of CR or VAT number sends it back to PENDING_APPROVAL.
// - Never deleted. Only ACTIVE suppliers can be chosen (lookup F2; B1 re-checks on save).
// - Events: supplier.pending_approval (to Finance), supplier.suspended (to Finance and Senior
//   Management) via the outbox; plus in-app notifications. The effect of a suspension on pending
//   requests (freeze, D-23) belongs to C1.
import type { CreateSupplierRequest, SupplierDto, UpdateSupplierRequest } from '@naqsh/contracts';
import type { z } from 'zod';

import {
  activeUsersWithRoles,
  AppError,
  appUrl,
  type AuthSession,
  type Config,
  type Db,
  enqueueEvent,
  eventRecipientsWithRoles,
  notifyUsers,
  type Tx,
  withTransaction,
  writeAudit,
} from '../../core/index.js';

type SupplierRow = Awaited<ReturnType<Db['supplier']['findUniqueOrThrow']>>;
type Contact = z.output<typeof SupplierDto>['contact'];

export const toSupplierDto = (row: SupplierRow): z.input<typeof SupplierDto> => ({
  id: row.id,
  name: row.name,
  crNumber: row.crNumber,
  vatNumber: row.vatNumber,
  contact: (row.contact ?? null) as Contact,
  status: row.status,
  statusReason: row.statusReason,
  approvedAt: row.approvedAt?.toISOString() ?? null,
});

const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';

const normalizeId = (value: string | undefined) => {
  const trimmed = value?.replace(/\s+/g, '');
  return trimmed === undefined || trimmed === '' ? null : trimmed;
};

const withVatConflict = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError('STATE_CONFLICT', 'Another supplier already has this VAT number.');
    }
    throw error;
  }
};

export interface SupplierServiceDeps {
  readonly db: Db;
  readonly config: Pick<Config, 'APP_ORIGINS'>;
}

const lockSupplier = async (tx: Tx, supplierId: string) => {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM suppliers WHERE id = ${supplierId}::uuid FOR UPDATE`;
  if (locked.length === 0) throw new AppError('NOT_FOUND');
  return tx.supplier.findUniqueOrThrow({ where: { id: supplierId } });
};

const announcePending = async (
  deps: SupplierServiceDeps,
  tx: Tx,
  supplier: SupplierRow,
  correlationId: string,
  now: Date,
  revision: string,
) => {
  const recipients = await eventRecipientsWithRoles(tx, ['FINANCE_MANAGER'], 'approver');
  await enqueueEvent(tx, {
    type: 'supplier.pending_approval',
    data: { supplier_id: supplier.id, name: supplier.name },
    recipients,
    idempotencyKey: `supplier.pending_approval:${supplier.id}:${revision}`,
    correlationId,
    links: { primary: appUrl(deps.config.APP_ORIGINS, `/suppliers/${supplier.id}`) },
    occurredAt: now,
  });
  await notifyUsers(
    tx,
    recipients.map((r) => r.user_id),
    {
      type: 'supplier.pending_approval',
      title: `مورد بانتظار اعتمادك: ${supplier.name}`,
      link: `/suppliers/${supplier.id}`,
      now,
    },
  );
};

// ------------------------------------------------------------------------------------------------

export interface SupplierListQuery {
  page: number;
  pageSize: number;
  q?: string | undefined;
  status?: SupplierRow['status'] | undefined;
}

export const listSuppliers = async (db: Db, query: SupplierListQuery) => {
  const search = query.q?.trim();
  const where = {
    ...(query.status ? { status: query.status } : {}),
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { vatNumber: { contains: search } },
            { crNumber: { contains: search } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    db.supplier.count({ where }),
    db.supplier.findMany({
      where,
      orderBy: [{ status: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return { items: rows.map(toSupplierDto), page: query.page, pageSize: query.pageSize, total };
};

export const getSupplier = async (db: Db, supplierId: string) => {
  const supplier = await db.supplier.findUnique({ where: { id: supplierId } });
  if (!supplier) throw new AppError('NOT_FOUND');
  return toSupplierDto(supplier);
};

export const createSupplier = async (
  deps: SupplierServiceDeps,
  actor: AuthSession,
  input: z.output<typeof CreateSupplierRequest>,
  correlationId: string,
  now: Date,
) =>
  withVatConflict(() =>
    withTransaction(deps.db, async (tx) => {
      const supplier = await tx.supplier.create({
        data: {
          name: input.name,
          crNumber: normalizeId(input.crNumber),
          vatNumber: normalizeId(input.vatNumber),
          ...(input.contact ? { contact: input.contact } : {}),
          createdById: actor.userId,
          createdAt: now,
        },
      });
      await announcePending(
        deps,
        tx,
        supplier,
        correlationId,
        now,
        supplier.createdAt.toISOString(),
      );
      await writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: actor.userId },
        action: 'supplier.created',
        entityType: 'supplier',
        entityId: supplier.id,
        changes: {
          name: supplier.name,
          crNumber: supplier.crNumber,
          vatNumber: supplier.vatNumber,
        },
        correlationId,
        occurredAt: now,
      });
      return toSupplierDto(supplier);
    }),
  );

export const updateSupplier = async (
  deps: SupplierServiceDeps,
  actor: AuthSession,
  supplierId: string,
  input: z.output<typeof UpdateSupplierRequest>,
  correlationId: string,
  now: Date,
) =>
  withVatConflict(() =>
    withTransaction(deps.db, async (tx) => {
      const current = await lockSupplier(tx, supplierId);
      if (current.status === 'REJECTED') {
        throw new AppError('STATE_CONFLICT', 'A rejected supplier is final; enter a new one.');
      }
      const crNumber =
        input.crNumber === undefined ? current.crNumber : normalizeId(input.crNumber);
      const vatNumber =
        input.vatNumber === undefined ? current.vatNumber : normalizeId(input.vatNumber);
      const identityChanged = crNumber !== current.crNumber || vatNumber !== current.vatNumber;
      const backToApproval = identityChanged && current.status !== 'PENDING_APPROVAL';

      const updated = await tx.supplier.update({
        where: { id: supplierId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          crNumber,
          vatNumber,
          ...(input.contact !== undefined ? { contact: input.contact } : {}),
          ...(backToApproval
            ? {
                status: 'PENDING_APPROVAL',
                statusReason: 'تغيير السجل التجاري أو الرقم الضريبي يتطلب إعادة الاعتماد',
                approvedById: null,
                approvedAt: null,
              }
            : {}),
        },
      });
      if (backToApproval) {
        await announcePending(deps, tx, updated, correlationId, now, now.toISOString());
      }
      const changes: Record<string, unknown> = {};
      if (input.name !== undefined && input.name !== current.name) {
        changes['name'] = { from: current.name, to: input.name };
      }
      if (crNumber !== current.crNumber)
        changes['crNumber'] = { from: current.crNumber, to: crNumber };
      if (vatNumber !== current.vatNumber)
        changes['vatNumber'] = { from: current.vatNumber, to: vatNumber };
      if (input.contact !== undefined) changes['contact'] = 'updated';
      if (backToApproval) changes['status'] = { from: current.status, to: 'PENDING_APPROVAL' };
      await writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: actor.userId },
        action: 'supplier.updated',
        entityType: 'supplier',
        entityId: supplierId,
        changes,
        correlationId,
        occurredAt: now,
      });
      return toSupplierDto(updated);
    }),
  );

type Transition = 'approve' | 'reject' | 'suspend' | 'reactivate';

const TRANSITIONS: Record<
  Transition,
  { from: SupplierRow['status']; to: SupplierRow['status']; action: string; title: string }
> = {
  approve: {
    from: 'PENDING_APPROVAL',
    to: 'ACTIVE',
    action: 'supplier.approved',
    title: 'اعتُمد المورد',
  },
  reject: {
    from: 'PENDING_APPROVAL',
    to: 'REJECTED',
    action: 'supplier.rejected',
    title: 'رُفض المورد',
  },
  suspend: { from: 'ACTIVE', to: 'SUSPENDED', action: 'supplier.suspended', title: 'أُوقف المورد' },
  reactivate: {
    from: 'SUSPENDED',
    to: 'ACTIVE',
    action: 'supplier.reactivated',
    title: 'أُعيد تفعيل المورد',
  },
};

export const transitionSupplier = async (
  deps: SupplierServiceDeps,
  actor: AuthSession,
  supplierId: string,
  transition: Transition,
  reason: string | undefined,
  correlationId: string,
  now: Date,
) =>
  withTransaction(deps.db, async (tx) => {
    const rule = TRANSITIONS[transition];
    const current = await lockSupplier(tx, supplierId);
    if (current.status !== rule.from) throw new AppError('STATE_CONFLICT');
    if (transition === 'approve' && current.createdById === actor.userId) {
      throw new AppError('RULE_VIOLATION', 'The person who entered a supplier cannot approve it.');
    }
    const updated = await tx.supplier.update({
      where: { id: supplierId },
      data: {
        status: rule.to,
        statusReason: transition === 'approve' ? null : (reason ?? null),
        ...(transition === 'approve' ? { approvedById: actor.userId, approvedAt: now } : {}),
      },
    });

    if (transition === 'suspend') {
      const recipients = await eventRecipientsWithRoles(
        tx,
        ['FINANCE_MANAGER', 'SENIOR_MANAGEMENT'],
        'informed',
      );
      await enqueueEvent(tx, {
        type: 'supplier.suspended',
        data: { supplier_id: updated.id, name: updated.name },
        recipients,
        idempotencyKey: `supplier.suspended:${updated.id}:${now.toISOString()}`,
        correlationId,
        priority: 'urgent',
        links: { primary: appUrl(deps.config.APP_ORIGINS, `/suppliers/${updated.id}`) },
        occurredAt: now,
      });
    }
    // In-app: the person who entered the supplier and Finance learn every decision.
    const finance = await activeUsersWithRoles(tx, ['FINANCE_MANAGER']);
    await notifyUsers(
      tx,
      [current.createdById, ...finance].filter((userId) => userId !== actor.userId),
      {
        type: rule.action,
        title: `${rule.title}: ${updated.name}`,
        link: `/suppliers/${updated.id}`,
        priority: transition === 'suspend' ? 'URGENT' : 'NORMAL',
        now,
      },
    );
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: rule.action,
      entityType: 'supplier',
      entityId: supplierId,
      changes: { status: { from: rule.from, to: rule.to }, reason: reason ?? null },
      correlationId,
      occurredAt: now,
    });
    return toSupplierDto(updated);
  });
