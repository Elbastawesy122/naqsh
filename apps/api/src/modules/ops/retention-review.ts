// Retention review and legal hold (OD-6, approved 2026-11-18; §20.3, D-56).
//
//   Auditor:            reviews records the daily job marked eligible; places or lifts a legal hold
//                       (reason: dispute, audit or obligation).
//   Senior Management:  approves or rejects disposal of a REVIEWED record that is not on hold.
//   Everyone:           every action is audited; a record on active legal hold can never carry an
//                       approved disposal (service rule + DB CHECK). Placing a hold on a record whose
//                       disposal was approved withdraws that approval (audited).
// Disposal EXECUTION stays disabled until EX-11 (legal opinion): `DISPOSAL_ENABLED` is false and
// no code path destroys a record. An approval is a recorded decision only.
import type {
  DisposalDecisionRequest,
  RetentionReviewDto,
  RetentionReviewListQuery,
  SetLegalHoldRequest,
} from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type Db,
  notifyUsers,
  type Tx,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import { DISPOSAL_ENABLED } from './retention.service.js';

type Row = NonNullable<Awaited<ReturnType<Db['retentionReview']['findUnique']>>>;

const toDto = (row: Row, reference: string | null): z.input<typeof RetentionReviewDto> => ({
  id: row.id,
  entityType: row.entityType,
  entityId: row.entityId,
  reference,
  eligibleAt: row.eligibleAt.toISOString(),
  status: row.status,
  reviewedBy: row.reviewedById,
  reviewedAt: row.reviewedAt?.toISOString() ?? null,
  legalHold: row.legalHold,
  legalHoldReason: row.legalHoldReason,
  legalHoldSetBy: row.legalHoldSetById,
  legalHoldSetAt: row.legalHoldSetAt?.toISOString() ?? null,
  disposalDecision: row.disposalDecision,
  disposalDecidedBy: row.disposalDecidedById,
  disposalDecidedAt: row.disposalDecidedAt?.toISOString() ?? null,
  disposalDecisionReason: row.disposalDecisionReason,
  disposalEnabled: DISPOSAL_ENABLED,
});

const referencesOf = async (db: Db | Tx, rows: readonly Row[]) => {
  const ids = rows.filter((r) => r.entityType === 'purchase_request').map((r) => r.entityId);
  const requests = await db.purchaseRequest.findMany({
    where: { id: { in: ids } },
    select: { id: true, requestNo: true },
  });
  return new Map(requests.map((r) => [r.id, r.requestNo]));
};

export const listRetentionReviews = async (
  db: Db,
  query: z.output<typeof RetentionReviewListQuery>,
) => {
  const where = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.legalHold ? { legalHold: query.legalHold === 'true' } : {}),
  };
  const [total, rows] = await Promise.all([
    db.retentionReview.count({ where }),
    db.retentionReview.findMany({
      where,
      orderBy: [{ eligibleAt: 'asc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  const refs = await referencesOf(db, rows);
  return {
    items: rows.map((r) => toDto(r, refs.get(r.entityId) ?? null)),
    page: query.page,
    pageSize: query.pageSize,
    total,
  };
};

const lockReview = async (tx: Tx, id: string) => {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM retention_reviews WHERE id = ${id}::uuid FOR UPDATE`;
  if (locked.length === 0) throw new AppError('NOT_FOUND');
  return tx.retentionReview.findUniqueOrThrow({ where: { id } });
};

const finish = async (tx: Tx, id: string) => {
  const row = await tx.retentionReview.findUniqueOrThrow({ where: { id } });
  const refs = await referencesOf(tx, [row]);
  return toDto(row, refs.get(row.entityId) ?? null);
};

const seniorManagement = async (tx: Tx) =>
  (
    await tx.user.findMany({
      where: { status: 'ACTIVE', roles: { some: { role: 'SENIOR_MANAGEMENT' } } },
      select: { id: true },
    })
  ).map((u) => u.id);

/** Auditor: mark an eligible record reviewed. */
export const reviewRecord = async (
  db: Db,
  actor: AuthSession,
  id: string,
  note: string | undefined,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const row = await lockReview(tx, id);
    if (row.status !== 'PENDING') throw new AppError('STATE_CONFLICT', 'Already reviewed.');
    await tx.retentionReview.update({
      where: { id },
      data: { status: 'REVIEWED', reviewedById: actor.userId, reviewedAt: now },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'retention.reviewed',
      entityType: 'retention_review',
      entityId: id,
      changes: { record: `${row.entityType}:${row.entityId}`, note: note ?? null },
      correlationId,
      occurredAt: now,
    });
    await notifyUsers(tx, await seniorManagement(tx), {
      type: 'retention.reviewed',
      title: 'سجل مستحق للإتلاف رُوجع وينتظر قرار الإدارة العليا',
      link: '/retention',
      now,
    });
    return finish(tx, id);
  });

/** Auditor: place or lift a legal hold (reason required either way). */
export const setLegalHold = async (
  db: Db,
  actor: AuthSession,
  id: string,
  input: z.output<typeof SetLegalHoldRequest>,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const row = await lockReview(tx, id);
    if (row.legalHold === input.legalHold) {
      throw new AppError(
        'STATE_CONFLICT',
        input.legalHold ? 'Already on legal hold.' : 'Not on legal hold.',
      );
    }
    const withdrawsApproval = input.legalHold && row.disposalDecision === 'APPROVED';
    await tx.retentionReview.update({
      where: { id },
      data: input.legalHold
        ? {
            legalHold: true,
            legalHoldReason: input.reason,
            legalHoldSetById: actor.userId,
            legalHoldSetAt: now,
            // OD-6: a held record can't stay approved for disposal (also a DB CHECK).
            ...(withdrawsApproval
              ? {
                  disposalDecision: null,
                  disposalDecidedById: null,
                  disposalDecidedAt: null,
                  disposalDecisionReason: null,
                }
              : {}),
          }
        : { legalHold: false, legalHoldReason: null, legalHoldSetById: null, legalHoldSetAt: null },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: input.legalHold ? 'retention.legal_hold_placed' : 'retention.legal_hold_lifted',
      entityType: 'retention_review',
      entityId: id,
      changes: {
        record: `${row.entityType}:${row.entityId}`,
        reason: input.reason,
        previous_reason: row.legalHoldReason,
        disposal_approval_withdrawn: withdrawsApproval
          ? {
              decided_by: row.disposalDecidedById,
              decided_at: row.disposalDecidedAt?.toISOString() ?? null,
            }
          : null,
      },
      correlationId,
      occurredAt: now,
    });
    return finish(tx, id);
  });

/** Senior Management: approve or reject disposal of a reviewed record that is not on hold. */
export const decideDisposal = async (
  db: Db,
  actor: AuthSession,
  id: string,
  input: z.output<typeof DisposalDecisionRequest>,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const row = await lockReview(tx, id);
    if (row.status !== 'REVIEWED') {
      throw new AppError('RULE_VIOLATION', 'The Auditor reviews the record first.', [
        { path: 'decision', message: 'يراجع المدقق السجل أولًا.' },
      ]);
    }
    if (row.legalHold) {
      throw new AppError('RULE_VIOLATION', 'The record is on legal hold.', [
        { path: 'decision', message: 'السجل تحت مانع قانوني: لا يمكن اعتماد إتلافه.' },
      ]);
    }
    if (row.disposalDecision !== null) {
      throw new AppError('STATE_CONFLICT', 'Disposal was already decided.');
    }
    await tx.retentionReview.update({
      where: { id },
      data: {
        disposalDecision: input.decision,
        disposalDecidedById: actor.userId,
        disposalDecidedAt: now,
        disposalDecisionReason: input.reason,
      },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action:
        input.decision === 'APPROVED'
          ? 'retention.disposal_approved'
          : 'retention.disposal_rejected',
      entityType: 'retention_review',
      entityId: id,
      changes: {
        record: `${row.entityType}:${row.entityId}`,
        reason: input.reason,
        reviewed_by: row.reviewedById,
        disposal_executed: false,
        disposal_enabled: DISPOSAL_ENABLED,
      },
      correlationId,
      occurredAt: now,
    });
    if (row.reviewedById) {
      await notifyUsers(tx, [row.reviewedById], {
        type: 'retention.disposal_decided',
        title:
          input.decision === 'APPROVED'
            ? 'اعتمدت الإدارة العليا إتلاف سجل (التنفيذ معطل حتى الرأي القانوني EX-11)'
            : 'رفضت الإدارة العليا إتلاف سجل',
        link: '/retention',
        now,
      });
    }
    return finish(tx, id);
  });
