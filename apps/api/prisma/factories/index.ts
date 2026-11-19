// Test-data factories (owned by F1, ND-36, §23.2 rule 4).
// Synthetic data only, never production data. Every phase builds its test data through these
// factories instead of another phase's API or UI. They write rows directly with Prisma, so they
// bypass business rules on purpose: use them to arrange state, not to test the rules.
import { randomBytes, randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';

import {
  type AttachmentCategory,
  type Authority,
  type Prisma,
  PrismaClient,
  type RequestStatus,
  type Role,
  type SupplierStatus,
} from '../../src/generated/prisma/client.js';

export const createPrismaClient = (connectionString: string): PrismaClient =>
  new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const hex = (bytes: number) => randomBytes(bytes).toString('hex');

export interface ItemInput {
  description?: string;
  quantity?: string;
  unit?: string;
  unitPrice?: string;
}

export const createFactories = (db: PrismaClient) => {
  let counter = 0;
  const seq = () => `${String(++counter).padStart(4, '0')}${hex(2)}`;

  const user = async (options: { roles?: Role[]; email?: string; fullName?: string } = {}) => {
    const id = seq();
    return db.user.create({
      data: {
        email: options.email ?? `user-${id}@example.test`,
        fullName: options.fullName ?? `Test User ${id}`,
        status: 'ACTIVE',
        mfaEnabled: true,
        roles: { create: (options.roles ?? ['REQUESTER']).map((role) => ({ role })) },
      },
      include: { roles: true },
    });
  };

  const department = async (name?: string) =>
    db.department.create({ data: { name: name ?? `Department ${seq()}` } });

  const project = async (
    options: { primaryPmId?: string; backupPmId?: string; memberIds?: string[] } = {},
  ) =>
    db.project.create({
      data: {
        code: `PRJ-${seq().toUpperCase()}`,
        name: `Project ${seq()}`,
        primaryPmId: options.primaryPmId ?? null,
        backupPmId: options.backupPmId ?? null,
        members: { create: (options.memberIds ?? []).map((userId) => ({ userId })) },
      },
    });

  const supplier = async (options: {
    createdById: string;
    approvedById?: string;
    status?: SupplierStatus;
  }) => {
    const status = options.status ?? 'ACTIVE';
    const approved = status === 'ACTIVE' || status === 'SUSPENDED';
    return db.supplier.create({
      data: {
        name: `Supplier ${seq()}`,
        crNumber: `CR${hex(4)}`,
        vatNumber: `3${hex(7)}`,
        status,
        statusReason: status === 'SUSPENDED' || status === 'REJECTED' ? 'Test fixture' : null,
        createdById: options.createdById,
        approvedById: approved ? (options.approvedById ?? options.createdById) : null,
        approvedAt: approved ? new Date() : null,
      },
    });
  };

  /** Reserves the next PR-YYYY-NNNNN number from the database sequence (ND-30). */
  const nextRequestNo = async () => {
    const [row] = await db.$queryRaw<
      { n: bigint }[]
    >`SELECT nextval('purchase_request_no_seq') AS n`;
    const year = new Date().getUTCFullYear();
    return `PR-${String(year)}-${String(row?.n ?? 0).padStart(5, '0')}`;
  };

  const purchaseRequest = async (options: {
    requesterId: string;
    projectId: string;
    departmentId: string;
    supplierId: string;
    status?: RequestStatus;
    items?: ItemInput[];
  }) => {
    const supplierRow = await db.supplier.findUniqueOrThrow({ where: { id: options.supplierId } });
    const items = (options.items ?? [{}]).map((item, index) => {
      const quantity = item.quantity ?? '1';
      const unitPrice = item.unitPrice ?? '100.00';
      return {
        lineNo: index + 1,
        description: item.description ?? `Item ${String(index + 1)}`,
        quantity,
        unit: item.unit ?? 'unit',
        unitPrice,
        lineTotal: (Number(quantity) * Number(unitPrice)).toFixed(2),
      };
    });
    const total = items.reduce((sum, item) => sum + Number(item.lineTotal), 0).toFixed(2);
    const data: Prisma.PurchaseRequestUncheckedCreateInput = {
      requestNo: await nextRequestNo(),
      projectId: options.projectId,
      departmentId: options.departmentId,
      requesterId: options.requesterId,
      supplierId: options.supplierId,
      supplierSnapshot: {
        id: supplierRow.id,
        name: supplierRow.name,
        crNumber: supplierRow.crNumber,
        vatNumber: supplierRow.vatNumber,
        capturedAt: new Date().toISOString(),
      },
      title: `Request ${seq()}`,
      totalAmount: total,
      status: options.status ?? 'DRAFT',
      budgetExceeded: false,
      items: { create: items },
    };
    return db.purchaseRequest.create({ data, include: { items: true } });
  };

  /** An ACTIVE cycle whose first step is PENDING and the rest WAITING (§7.1, §7.2). */
  const approvalCycle = async (options: {
    requestId: string;
    chain: Authority[];
    cycleNo?: number;
  }) => {
    const request = await db.purchaseRequest.findUniqueOrThrow({
      where: { id: options.requestId },
    });
    return db.approvalCycle.create({
      data: {
        requestId: request.id,
        cycleNo: options.cycleNo ?? 1,
        policyCode: 'FIN-POL-007',
        policyVersion: '2.0',
        amountSnapshot: request.totalAmount,
        requestVersion: request.version,
        requestSnapshot: {
          requestNo: request.requestNo,
          totalAmount: request.totalAmount.toFixed(2),
        },
        steps: {
          create: options.chain.map((authority, index) => ({
            stepOrder: index + 1,
            stage: index + 1,
            requiredAuthority: authority,
            status: index === 0 ? 'PENDING' : 'WAITING',
            assignedAt: index === 0 ? new Date() : null,
          })),
        },
      },
      include: { steps: { orderBy: { stepOrder: 'asc' } } },
    });
  };

  const attachmentData = (category: AttachmentCategory, uploadedById: string) => ({
    category,
    originalName: `document-${seq()}.pdf`,
    storageKey: `test/${randomUUID()}`,
    detectedMime: 'application/pdf',
    sizeBytes: 1024,
    sha256: hex(32),
    validationStatus: 'ACCEPTED' as const,
    uploadedById,
  });

  const requestAttachment = async (options: {
    requestId: string;
    uploadedById: string;
    category?: 'QUOTATION' | 'EXCEPTION_SUPPORT' | 'SUPPORTING';
  }) =>
    db.attachment.create({
      data: {
        ...attachmentData(options.category ?? 'QUOTATION', options.uploadedById),
        requestId: options.requestId,
      },
    });

  /**
   * A delegation with its mandatory signed document, created in one transaction thanks to the
   * deferrable foreign key (§7.5). Approved by default.
   */
  const delegation = async (options: {
    delegatorId: string;
    delegateId: string;
    approvedById?: string;
    authority?: Authority;
    projectIds?: string[];
    startsAt?: Date;
    endsAt?: Date;
  }) => {
    const id = randomUUID();
    const documentId = randomUUID();
    const startsAt = options.startsAt ?? new Date(Date.now() - 3600_000);
    const endsAt = options.endsAt ?? new Date(Date.now() + 7 * 24 * 3600_000);
    const approved = options.approvedById !== undefined;
    await db.$transaction([
      db.delegation.create({
        data: {
          id,
          delegatorId: options.delegatorId,
          delegateId: options.delegateId,
          requestedById: options.delegatorId,
          authority: options.authority ?? 'FINANCE',
          startsAt,
          endsAt,
          status: approved ? 'APPROVED' : 'PENDING',
          approvedById: options.approvedById ?? null,
          approvedAt: approved ? new Date() : null,
          documentAttachmentId: documentId,
          projects: { create: (options.projectIds ?? []).map((projectId) => ({ projectId })) },
        },
      }),
      db.attachment.create({
        data: {
          id: documentId,
          ...attachmentData('DELEGATION_DOC', options.delegatorId),
          delegationId: id,
        },
      }),
    ]);
    return db.delegation.findUniqueOrThrow({ where: { id }, include: { projects: true } });
  };

  return {
    user,
    department,
    project,
    supplier,
    nextRequestNo,
    purchaseRequest,
    approvalCycle,
    requestAttachment,
    delegation,
  };
};

export type Factories = ReturnType<typeof createFactories>;
