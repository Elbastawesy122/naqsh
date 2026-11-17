// Notifications & integration module (N1): in-app notifications, the outbox sender, and the n8n
// integration API. Public surface only; other modules import from here.
export {
  buildIntegrationRouter,
  INTEGRATION_PREFIX,
  type IntegrationRoute,
} from './integration.router.js';
export {
  authenticateIntegration,
  claimDelivery,
  createIntegrationClient,
  generateIntegrationKey,
  hashIntegrationKey,
  recordDeliveryResult,
} from './integration.service.js';
export { createIntegrationRoutes, createNotificationRoutes } from './notifications.routes.js';
export {
  dispatchDueEvents,
  outboxSenderJob,
  retryDelaySeconds,
  signWebhook,
  webhookTargetFrom,
  type FetchLike,
  type SenderRunResult,
  type WebhookTarget,
} from './sender.service.js';
export {
  claimAlert,
  dueAlerts,
  openExceptions,
  periodReport,
  recordWorkflowFailure,
} from './monitoring.service.js';
export {
  followUpJob,
  generateDelegationNotices,
  generateStepFollowUps,
} from './schedulers/follow-up.js';
export {
  generatePeriodCloses,
  latestMonthlyPeriod,
  latestWeeklyPeriod,
  periodFromLabel,
  reportPeriodJob,
} from './schedulers/report-periods.js';
