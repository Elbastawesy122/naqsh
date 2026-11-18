// Ops module (D3): backups, restore records, retention identification. Disposal is disabled.
import type { Db, JobDefinition, Logger } from '../../core/index.js';
import { identifyEligibleRecords } from './retention.service.js';

export {
  backupDatabase,
  copyNewFiles,
  DB_PREFIX,
  dumpKeyFor,
  FILES_PREFIX,
  pruneBackups,
  recordBackupFailure,
  recordRestore,
  runDailyBackup,
  verifyBackup,
  type BackupDeps,
  type RestoreRecord,
} from './backup.service.js';
export { createRetentionRoutes } from './retention.routes.js';
export {
  decideDisposal,
  listRetentionReviews,
  reviewRecord,
  setLegalHold,
} from './retention-review.js';
export {
  assertDisposalDisabled,
  DISPOSAL_ENABLED,
  identifyEligibleRecords,
} from './retention.service.js';

/** Daily identification of records due for a disposal review (registered on the API scheduler). */
export const retentionJob = (deps: { db: Db; logger: Logger }): JobDefinition => ({
  name: 'ops.retention-identification',
  intervalMs: 24 * 60 * 60_000,
  run: async ({ logger }) => {
    const added = await identifyEligibleRecords(deps, new Date());
    if (added > 0) logger.info('retention review candidates added', { added });
  },
});
