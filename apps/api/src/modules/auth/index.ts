// Auth module (F3; A1 adds users and governance). Public surface for server.ts and other modules.
import type { Config, CoreDeps, RouteImplementation } from '../../core/index.js';
import { createAuthRoutes } from './auth.routes.js';
import { createUserRoutes } from './users.routes.js';
import type { AuthServiceDeps } from './auth.service.js';
import { createSecretBox } from './crypto/secrets.js';
import { createDisabledMailer, createResendMailer, type Mailer } from './mail.js';
import { createAuthRateLimiter } from './rate-limit.js';

export {
  createFirstAdmin,
  issueInvitation,
  revokeUserSessions,
  FINANCIAL_ROLES,
} from './auth.service.js';
export type { AuthServiceDeps } from './auth.service.js';
export { createMemoryMailer, type Mailer, type MailMessage, templates } from './mail.js';
export { totpAt } from './crypto/totp.js';
export { hashPassword } from './crypto/password.js';
export { createSecretBox } from './crypto/secrets.js';

/** The mailer from configuration: Resend when both variables are set, otherwise disabled (ND-21). */
export const mailerFromConfig = (config: Config, logger: CoreDeps['logger']): Mailer =>
  config.RESEND_API_KEY && config.MAIL_FROM
    ? createResendMailer({ apiKey: config.RESEND_API_KEY, from: config.MAIL_FROM, logger })
    : createDisabledMailer(logger);

export const createAuthModule = (
  core: CoreDeps,
  overrides: Partial<Pick<AuthServiceDeps, 'mailer'>> = {},
): { deps: AuthServiceDeps; routes: readonly RouteImplementation[] } => {
  const deps: AuthServiceDeps = {
    db: core.db,
    config: core.config,
    logger: core.logger,
    mailer: overrides.mailer ?? mailerFromConfig(core.config, core.logger),
    limiter: createAuthRateLimiter({
      windowMs: core.config.AUTH_RATE_LIMIT_WINDOW_MS,
      perEmail: core.config.AUTH_RATE_LIMIT_PER_EMAIL,
      perClient: core.config.AUTH_RATE_LIMIT_PER_CLIENT,
    }),
    secretBox: createSecretBox(core.config.TOTP_ENCRYPTION_KEY),
  };
  return { deps, routes: [...createAuthRoutes(deps), ...createUserRoutes(deps)] };
};
