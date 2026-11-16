// Requests module (B1). Public surface for server.ts and later modules (C1 submits requests).
import type { JobDefinition } from '../../core/index.js';
import { type DetectionDeps, runReviewFlagDetection } from './review-flags.service.js';

export { createRequestRoutes } from './requests.routes.js';
export { readableWhere, toRequestDto } from './requests.service.js';
export { runReviewFlagDetection } from './review-flags.service.js';

/** §5.4 detection job (registered on the F2 scheduler when SCHEDULER_ENABLED). Idempotent. */
export const reviewFlagJob = (deps: DetectionDeps): JobDefinition => ({
  name: 'requests.review-flag-detection',
  intervalMs: 15 * 60_000,
  run: async ({ logger }) => {
    const result = await runReviewFlagDetection(deps, new Date());
    logger.info('review flag detection finished', result);
  },
});
