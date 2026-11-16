// Transaction helper (F2, §15.3, §12.7). Business changes, their audit entries and their outbox
// events are written through the same `tx`, so they commit or roll back together.
import { type Db, Prisma, type Tx } from './client.js';

export interface TransactionOptions {
  /** Default ReadCommitted (PostgreSQL's default). Use Serializable only where a rule needs it. */
  readonly isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Max time to wait for a pooled connection (ms). */
  readonly maxWait?: number;
  /** Max time the whole transaction may run (ms). Audit writes wait on a lock, so keep slack. */
  readonly timeout?: number;
}

const DEFAULTS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 5_000,
  timeout: 15_000,
} as const;

/**
 * Runs `work` in one database transaction. A thrown error rolls back everything written through
 * `tx`, including audit entries and outbox events, and is re-thrown to the caller.
 */
export const withTransaction = <T>(
  db: Db,
  work: (tx: Tx) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> => db.$transaction(work, { ...DEFAULTS, ...options });
