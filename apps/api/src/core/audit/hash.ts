// Audit hash chain (F2, §11.2, §11.3 layer 3, ND-25). Pure functions: no database access, so the
// format is unit-tested on its own and the verifier recomputes exactly what the writer stored.
//
// hash(n) = SHA-256( "naqsh-audit-v1\n" + canonicalJson(record n including prev_hash) )
// prev_hash(n) = hash(n-1); prev_hash of the first entry is null.
// Editing any field of an entry changes its hash; deleting or reordering an entry breaks the
// prev_hash link of the next one. Rewriting the whole chain is caught by the daily hash pin (WF-03).
import { createHash } from 'node:crypto';

export const AUDIT_HASH_VERSION = 'naqsh-audit-v1';

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = Record<string, JsonValue>;

/** The fields that are hashed, exactly as stored in audit_logs. */
export interface AuditHashInput {
  readonly seq: string;
  readonly occurredAt: string;
  readonly actorUserId: string | null;
  readonly actorType: string;
  readonly delegationId: string | null;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly changes: JsonValue | null;
  readonly correlationId: string;
  readonly prevHash: string | null;
}

/**
 * Deterministic JSON: object keys sorted (by UTF-16 code unit), no whitespace. PostgreSQL jsonb
 * reorders keys, so the hash can't depend on insertion order.
 */
export const canonicalJson = (value: unknown): string => {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value))
        throw new TypeError('Audit data must not contain NaN or Infinity');
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
      const prototype = Object.getPrototypeOf(value) as unknown;
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError(
          'Audit data must be plain JSON (no Date, Decimal, Map or class instances)',
        );
      }
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
    }
    default:
      throw new TypeError(`Audit data must be plain JSON (got ${typeof value})`);
  }
};

export const computeAuditHash = (input: AuditHashInput): string =>
  createHash('sha256')
    .update(`${AUDIT_HASH_VERSION}\n`, 'utf8')
    .update(
      canonicalJson({
        seq: input.seq,
        occurred_at: input.occurredAt,
        actor_user_id: input.actorUserId,
        actor_type: input.actorType,
        delegation_id: input.delegationId,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId,
        changes: input.changes,
        correlation_id: input.correlationId,
        prev_hash: input.prevHash,
      }),
      'utf8',
    )
    .digest('hex');

/**
 * Normalizes caller data to what jsonb will hand back (a JSON round trip drops undefined and
 * turns -0 into 0), validating that it is plain JSON on the way.
 */
export const normalizeChanges = (changes: unknown): JsonValue | null => {
  if (changes === undefined || changes === null) return null;
  canonicalJson(changes); // throws on non-JSON data
  return JSON.parse(JSON.stringify(changes)) as JsonValue;
};
