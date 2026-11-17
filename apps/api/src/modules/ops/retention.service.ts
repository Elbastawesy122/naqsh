// Retention identification (D3, §20.3; D-56). Disposal itself is DISABLED (EX-11).
//
// The job lists closed purchase requests (APPROVED or CANCELLED) whose closing is older than
// CFG-12.record_retention_years as PENDING rows in `retention_reviews`, for a later review with a
// "legal hold" flag. It never deletes, anonymises or changes the records themselves.
//
// The review screen and its endpoints wait for an owner decision on who reviews and approves
// disposal (docs/domain-contracts.md §4 item 4; tracker OD-6). There is no disposal code path:
// `DISPOSAL_ENABLED` is a constant false and `assertDisposalDisabled` is the single guard any
// future disposal code must call.
import { type Db, getSetting, type Logger, withTransaction, writeAudit } from '../../core/index.js';

/** Disposal stays off until a legal opinion (EX-11) and an owner decision. Not a setting. */
export const DISPOSAL_ENABLED = false as const;

/** Always throws: enabling disposal is a reviewed code change, never a runtime switch. */
export const assertDisposalDisabled = (): never => {
  throw new Error('Disposal is disabled until EX-11 (legal opinion) and an owner decision');
};

const CLOSED = ['APPROVED', 'CANCELLED'] as const;

/** Adds newly eligible requests to retention_reviews (idempotent). Returns how many were added. */
export const identifyEligibleRecords = async (
  deps: { db: Db; logger: Logger },
  now: Date,
): Promise<number> => {
  const years = await getSetting(deps.db, 'CFG-12.record_retention_years', deps.logger);
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
  const eligible = await deps.db.purchaseRequest.findMany({
    where: { status: { in: [...CLOSED] }, updatedAt: { lte: cutoff } },
    select: { id: true, updatedAt: true },
  });
  if (eligible.length === 0) return 0;
  return withTransaction(deps.db, async (tx) => {
    const added = await tx.retentionReview.createMany({
      data: eligible.map((r) => {
        const eligibleAt = new Date(r.updatedAt);
        eligibleAt.setUTCFullYear(eligibleAt.getUTCFullYear() + years);
        return { entityType: 'purchase_request', entityId: r.id, eligibleAt, createdAt: now };
      }),
      skipDuplicates: true,
    });
    if (added.count > 0) {
      await writeAudit(tx, {
        actor: { type: 'SYSTEM' },
        action: 'retention.identified',
        entityType: 'retention_review',
        entityId: null,
        changes: { added: added.count, retentionYears: years, cutoff: cutoff.toISOString() },
        correlationId: `job_retention_${now.toISOString()}`,
        occurredAt: now,
      });
    }
    return added.count;
  });
};
