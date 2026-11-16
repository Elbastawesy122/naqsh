// Audit writer (F2, §11, ND-25, ND-26). Appends one entry to audit_logs inside the caller's
// transaction, so the entry exists if and only if the business change commits.
//
// Serialization: the hash chain needs a strict order. Each append takes a transaction-scoped
// advisory lock, then reserves `seq` and reads the previous hash while holding it. The lock is
// released at COMMIT/ROLLBACK, so the next writer always sees the committed predecessor and
// `seq` order equals chain order. A rolled-back transaction leaves a gap in `seq` (sequences are
// not transactional); gaps are harmless because the chain links by prev_hash, not by seq.
//
// Cost: audited transactions are serialized from their first audit write until they finish.
// Write the audit entry as the last step of the transaction to keep that window short.
//
// Content rules (§11.2, ND-26): people by id only; no names, emails, IPs, passwords, tokens or
// document content in `changes`.
import { Prisma, type Tx } from '../db/client.js';
import { ADVISORY_LOCKS } from '../db/locks.js';
import { computeAuditHash, type JsonValue, normalizeChanges } from './hash.js';

export type AuditActor =
  | { readonly type: 'PRINCIPAL'; readonly userId: string }
  | { readonly type: 'DELEGATE'; readonly userId: string; readonly delegationId: string }
  | { readonly type: 'SYSTEM' }
  | { readonly type: 'INTEGRATION' };

export interface AuditEntryInput {
  readonly actor: AuditActor;
  /** `<entity>.<action>`, e.g. `settings.updated`. */
  readonly action: string;
  readonly entityType: string;
  readonly entityId?: string | null;
  /** Changed fields (plain JSON). Ids only for people. */
  readonly changes?: Record<string, unknown> | null;
  readonly correlationId: string;
  /** Defaults to now. Stored with millisecond precision (timestamptz(3)). */
  readonly occurredAt?: Date;
}

export interface WrittenAuditEntry {
  readonly seq: bigint;
  readonly hash: string;
  readonly prevHash: string | null;
}

const toMillisecondDate = (date: Date) => new Date(Math.floor(date.getTime()));

export const writeAudit = async (tx: Tx, input: AuditEntryInput): Promise<WrittenAuditEntry> => {
  const changes: JsonValue | null = normalizeChanges(input.changes);
  const occurredAt = toMillisecondDate(input.occurredAt ?? new Date());
  const actorUserId =
    input.actor.type === 'PRINCIPAL' || input.actor.type === 'DELEGATE' ? input.actor.userId : null;
  const delegationId = input.actor.type === 'DELEGATE' ? input.actor.delegationId : null;

  // 1. Serialize appenders until this transaction ends.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.namespace}::int, ${ADVISORY_LOCKS.auditChain}::int)`;

  // 2. Previous link and our seq, both read under the lock.
  const previous = await tx.$queryRaw<{ hash: string }[]>`
    SELECT hash FROM audit_logs ORDER BY seq DESC LIMIT 1`;
  const prevHash = previous[0]?.hash ?? null;
  const reserved = await tx.$queryRaw<{ seq: string }[]>`
    SELECT nextval(pg_get_serial_sequence('audit_logs', 'seq'))::text AS seq`;
  const seqText = reserved[0]?.seq;
  if (!seqText) throw new Error('Could not reserve an audit sequence number');

  const hash = computeAuditHash({
    seq: seqText,
    occurredAt: occurredAt.toISOString(),
    actorUserId,
    actorType: input.actor.type,
    delegationId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    changes,
    correlationId: input.correlationId,
    prevHash,
  });

  const seq = BigInt(seqText);
  await tx.auditLog.create({
    data: {
      seq,
      occurredAt,
      actorUserId,
      actorType: input.actor.type,
      delegationId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      changes: changes === null ? Prisma.DbNull : (changes as Prisma.InputJsonValue),
      correlationId: input.correlationId,
      prevHash,
      hash,
    },
  });
  return { seq, hash, prevHash };
};
