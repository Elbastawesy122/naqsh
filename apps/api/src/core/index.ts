// Public surface of the API core (F2). Modules import from here, never from core internals
// (§16.2 boundary rules). Test-only helpers are NOT exported here: import
// `core/testing/test-sessions.js` from test code only.
export {
  AuditIsolationError,
  writeAudit,
  type AuditActor,
  type AuditEntryInput,
} from './audit/writer.js';
export { verifyAuditChain, type AuditVerifyResult } from './audit/verify.js';
export { canonicalJson, computeAuditHash } from './audit/hash.js';
export { enqueueEvent, type OutboxEventInput, type EnqueuedEvent } from './outbox/writer.js';
export { withTransaction, type TransactionOptions } from './db/transaction.js';
export { createDbClient, type Db, type Prisma, type Tx } from './db/client.js';
export { AppError, parseOrThrow } from './errors.js';
export { can, scopesFor, isStepUpPermission } from './auth/permissions.js';
export {
  assertProjectInScope,
  inProjectScope,
  projectsOfUser,
  resolveProjectScope,
  type ProjectScope,
} from './auth/scope.js';
export {
  SESSION_COOKIE,
  hashSessionToken,
  loadSessionById,
  type AuthSession,
} from './auth/session.js';
export { CSRF_HEADER, csrfTokenFor } from './http/csrf.js';
export { ORIGIN_SECRET_HEADER } from './http/security.js';
export { requestContext, type RequestContext } from './context.js';
export {
  createAdminRequest,
  decideAdminRequest,
  type AdminRequestRecord,
} from './admin-requests/admin-requests.js';
export {
  activeUsersWithRoles,
  appUrl,
  eventRecipientsWithRoles,
  notifyUsers,
  type NotificationInput,
} from './notifications/notify.js';
export { type EventRecipient } from './outbox/writer.js';
export { getSetting, getSettings } from './settings/settings.service.js';
export { SETTINGS, type SettingKey, type SettingValue } from './settings/definitions.js';
export { createScheduler, type JobDefinition, type Scheduler } from './scheduler/scheduler.js';
export type {
  RouteImplementation,
  RouteHandler,
  HandlerArgs,
  CoreDeps,
} from './routes/registry.js';
export { createLogger, type Logger } from './logger.js';
export { loadConfig, type Config } from './config.js';
export {
  createStorage,
  createFilesystemStorage,
  type ObjectStorage,
  type StorageConfig,
} from './storage/index.js';
export {
  createFilesystemBucket,
  createS3Bucket,
  type BucketObject,
  type OpsBucket,
} from './storage/bucket.js';
