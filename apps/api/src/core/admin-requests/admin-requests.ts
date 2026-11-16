// General admin requests (F2, §4.3, D-36, ND-10): the maker-checker record shared by sensitive
// role grants (A1) and project reactivation (A2). F2 owns the mechanics only: create, decide
// under a row lock, enforce "the decider is neither the requester nor the beneficiary", audit.
// The effect of an approval (granting the role, reactivating the project) is applied by the
// owning module in the SAME transaction, after `decideAdminRequest` returns APPROVED.
// The HTTP endpoints (/api/admin-requests*) are A1's.
import type { AdminRequestType } from '../../generated/prisma/client.js';
import { writeAudit } from '../audit/writer.js';
import type { Prisma, Tx } from '../db/client.js';
import { AppError } from '../errors.js';

export interface AdminRequestRecord {
  readonly id: string;
  readonly type: AdminRequestType;
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED';
  readonly payload: unknown;
  readonly requestedById: string;
  readonly beneficiaryUserId: string | null;
  readonly decidedById: string | null;
  readonly decidedAt: Date | null;
  readonly decisionReason: string | null;
  readonly createdAt: Date;
}

export interface CreateAdminRequestInput {
  readonly type: AdminRequestType;
  /** Type-specific details, already validated by the owning module (ids only, ND-26). */
  readonly payload: Record<string, unknown>;
  readonly beneficiaryUserId?: string | null;
  readonly requestedById: string;
  readonly correlationId: string;
}

export const createAdminRequest = async (
  tx: Tx,
  input: CreateAdminRequestInput,
): Promise<AdminRequestRecord> => {
  const created = await tx.adminRequest.create({
    data: {
      type: input.type,
      payload: input.payload as Prisma.InputJsonValue,
      requestedById: input.requestedById,
      beneficiaryUserId: input.beneficiaryUserId ?? null,
    },
  });
  await writeAudit(tx, {
    actor: { type: 'PRINCIPAL', userId: input.requestedById },
    action: 'admin_request.created',
    entityType: 'admin_request',
    entityId: created.id,
    changes: {
      type: created.type,
      beneficiary_user_id: created.beneficiaryUserId,
      payload: input.payload,
    },
    correlationId: input.correlationId,
  });
  return created;
};

export interface DecideAdminRequestInput {
  readonly id: string;
  readonly decision: 'APPROVED' | 'REJECTED';
  /** Mandatory when rejecting. */
  readonly reason?: string | null;
  readonly decidedById: string;
  readonly correlationId: string;
  readonly now: Date;
}

/**
 * Decides a PENDING request. Concurrent decisions are serialized by the row lock: exactly one
 * succeeds and the others get STATE_CONFLICT. The database CHECKs back up the maker-checker rule.
 */
export const decideAdminRequest = async (
  tx: Tx,
  input: DecideAdminRequestInput,
): Promise<AdminRequestRecord> => {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM admin_requests WHERE id = ${input.id}::uuid FOR UPDATE`;
  if (locked.length === 0) throw new AppError('NOT_FOUND');
  const current = await tx.adminRequest.findUniqueOrThrow({ where: { id: input.id } });

  if (current.status !== 'PENDING') throw new AppError('STATE_CONFLICT');
  if (current.requestedById === input.decidedById) {
    throw new AppError('RULE_VIOLATION', 'The requester cannot decide their own request.');
  }
  if (current.beneficiaryUserId !== null && current.beneficiaryUserId === input.decidedById) {
    throw new AppError('RULE_VIOLATION', 'The beneficiary cannot decide this request.');
  }
  const reason = input.reason?.trim() ?? '';
  if (input.decision === 'REJECTED' && reason === '') {
    throw new AppError('VALIDATION_FAILED', undefined, [
      { path: 'reason', message: 'A reason is required to reject.' },
    ]);
  }

  const decided = await tx.adminRequest.update({
    where: { id: input.id },
    data: {
      status: input.decision,
      decidedById: input.decidedById,
      decidedAt: input.now,
      decisionReason: reason === '' ? null : reason,
    },
  });
  await writeAudit(tx, {
    actor: { type: 'PRINCIPAL', userId: input.decidedById },
    action: input.decision === 'APPROVED' ? 'admin_request.approved' : 'admin_request.rejected',
    entityType: 'admin_request',
    entityId: decided.id,
    changes: {
      type: decided.type,
      status: { from: 'PENDING', to: decided.status },
      reason: decided.decisionReason,
    },
    correlationId: input.correlationId,
    occurredAt: input.now,
  });
  return decided;
};
