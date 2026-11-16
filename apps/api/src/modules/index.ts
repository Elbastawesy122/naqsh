// Every module's routes, in one place, so server.ts and the integration tests mount the same set.
import type { CoreDeps, RouteImplementation } from '../core/index.js';
import { createProjectRoutes } from './projects/index.js';
import { createRequestRoutes } from './requests/index.js';
import { createSupplierRoutes } from './suppliers/index.js';

/** Module routes besides auth (which needs its mailer and limiter, built separately). */
export const buildModuleRoutes = (
  core: CoreDeps,
  authRoutes: readonly RouteImplementation[],
): RouteImplementation[] => [
  ...authRoutes,
  ...createProjectRoutes(core),
  ...createSupplierRoutes(core),
  ...createRequestRoutes(core),
];
