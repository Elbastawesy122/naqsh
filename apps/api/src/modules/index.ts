// Every module's routes, in one place, so server.ts and the integration tests mount the same set.
import {
  type CoreDeps,
  createStorage,
  type ObjectStorage,
  type RouteImplementation,
} from '../core/index.js';
import { createAiIntegrationRoutes, createAiRoutes } from './ai-support/index.js';
import { createApprovalRoutes } from './approvals/index.js';
import { createDelegationRoutes } from './delegations/index.js';
import { buildDirectUploadRouter, createAttachmentRoutes } from './attachments/index.js';
import { createAuditRoutes } from './audit/index.js';
import {
  buildIntegrationRouter,
  createIntegrationRoutes,
  createNotificationRoutes,
} from './notifications/index.js';
import { createLegacyRoutes } from './legacy/index.js';
import { createRetentionRoutes } from './ops/index.js';
import { createProjectRoutes } from './projects/index.js';
import { createReportRoutes } from './reports/index.js';
import { createRequestRoutes } from './requests/index.js';
import { createSupplierRoutes } from './suppliers/index.js';

export interface ModuleOptions {
  /** File storage (B2). Defaults to the configured driver (the private bucket in production). */
  readonly storage?: ObjectStorage;
}

/** Module routes besides auth (which needs its mailer and limiter, built separately). */
export const buildModuleRoutes = (
  core: CoreDeps,
  authRoutes: readonly RouteImplementation[],
  options: ModuleOptions = {},
): RouteImplementation[] => [
  ...authRoutes,
  ...createProjectRoutes(core),
  ...createSupplierRoutes(core),
  ...createRequestRoutes(core),
  ...createApprovalRoutes(core),
  ...createAttachmentRoutes(core, options.storage ?? createStorage(core.config)),
  ...createDelegationRoutes(core, options.storage ?? createStorage(core.config)),
  ...createAuditRoutes(core),
  ...createReportRoutes(core),
  ...createNotificationRoutes(core),
  ...createLegacyRoutes(core),
  ...createRetentionRoutes(core),
  ...createAiRoutes(core),
];

/** The n8n integration API (N1; AI1 records), mounted by app.ts at /integrations/v1. */
export const buildIntegrationApi = (core: CoreDeps) =>
  buildIntegrationRouter(core, [
    ...createIntegrationRoutes(),
    ...createAiIntegrationRoutes(() => createStorage(core.config)),
  ]);

/** §14.4 direct upload path (T-05 fallback), mounted by app.ts at /uploads/v1. */
export const buildDirectUploads = (core: CoreDeps, storage?: ObjectStorage) =>
  buildDirectUploadRouter(core, storage ?? createStorage(core.config));
