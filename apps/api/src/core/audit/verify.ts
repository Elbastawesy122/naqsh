// Audit chain verification (F2, §11.3 layer 3). D1 exposes it as GET /api/audit-logs/verify;
// WF-03's daily pin (N2) reads the last hash. Returns the F1 `AuditVerifyResponse` shape.
//
// Detects: an edited entry (its hash no longer matches its content), a deleted or reordered entry
// (the next entry's prev_hash no longer matches), and a deleted first entry. It cannot detect the
// removal of the newest entries or a full rewrite of the chain: the daily pin covers those.
import type { Db } from '../db/client.js';
import { computeAuditHash, type JsonValue } from './hash.js';

export interface AuditVerifyResult {
  readonly valid: boolean;
  readonly checkedFromSeq: string;
  readonly checkedToSeq: string;
  readonly firstInvalidSeq: string | null;
}

export interface VerifyOptions {
  readonly fromSeq?: bigint;
  readonly toSeq?: bigint;
  /** Rows read per query. */
  readonly batchSize?: number;
}

export const verifyAuditChain = async (
  db: Db,
  options: VerifyOptions = {},
): Promise<AuditVerifyResult> => {
  const batchSize = options.batchSize ?? 1000;
  const fromSeq = options.fromSeq ?? 1n;

  // The link into the checked range: the entry right before it (none for the very first one).
  const before = await db.auditLog.findFirst({
    where: { seq: { lt: fromSeq } },
    orderBy: { seq: 'desc' },
    select: { hash: true },
  });
  let expectedPrev: string | null = before?.hash ?? null;
  let cursor = fromSeq - 1n;
  let first: bigint | undefined;
  let last: bigint | undefined;

  for (;;) {
    const rows = await db.auditLog.findMany({
      where: {
        seq: { gt: cursor, ...(options.toSeq === undefined ? {} : { lte: options.toSeq }) },
      },
      orderBy: { seq: 'asc' },
      take: batchSize,
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      first ??= row.seq;
      last = row.seq;
      const recomputed = computeAuditHash({
        seq: row.seq.toString(),
        occurredAt: row.occurredAt.toISOString(),
        actorUserId: row.actorUserId,
        actorType: row.actorType,
        delegationId: row.delegationId,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        changes: row.changes as JsonValue | null,
        correlationId: row.correlationId,
        prevHash: row.prevHash,
      });
      if (row.prevHash !== expectedPrev || row.hash !== recomputed) {
        return {
          valid: false,
          checkedFromSeq: first.toString(),
          checkedToSeq: row.seq.toString(),
          firstInvalidSeq: row.seq.toString(),
        };
      }
      expectedPrev = row.hash;
      cursor = row.seq;
    }
  }

  return {
    valid: true,
    checkedFromSeq: (first ?? 0n).toString(),
    checkedToSeq: (last ?? 0n).toString(),
    firstInvalidSeq: null,
  };
};
