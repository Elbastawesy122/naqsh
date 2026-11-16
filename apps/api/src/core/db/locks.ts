// PostgreSQL advisory lock keys (F2). All Naqsh locks use the two-int4 form
// pg_advisory_*lock(namespace, key), which never collides with single-bigint advisory locks.
export const ADVISORY_LOCKS = {
  /** Arbitrary constant identifying Naqsh ("NQ"). */
  namespace: 0x4e51,
  /** Serializes audit-chain appends (transaction-scoped). */
  auditChain: 1,
  /**
   * Scheduler jobs use key = hashtext('<job name>') under this namespace instead; it is a
   * different namespace so a job can never contend with the audit chain.
   */
  schedulerNamespace: 0x4e52,
} as const;
