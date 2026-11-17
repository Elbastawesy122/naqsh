// Audit module (D1): viewer, verification, protected export and the daily pin job.
import type { JobDefinition } from '../../core/index.js';
import { type PinDeps, pinDailyHash } from './audit.service.js';

export { createAuditRoutes } from './audit.routes.js';
export { csvCell, exportAudit, pinDailyHash, queryAudit } from './audit.service.js';

/**
 * Hourly check that writes the day's pin once (idempotency key per Riyadh date), so a missed hour
 * or a restart never skips a day.
 */
export const auditPinJob = (deps: PinDeps): JobDefinition => ({
  name: 'audit.daily-pin',
  intervalMs: 60 * 60_000,
  run: async ({ logger }) => {
    const created = await pinDailyHash(deps, new Date());
    if (created) logger.info('audit daily pin written');
  },
});
