// API process entrypoint (F2). Validates configuration, refuses a privileged database role,
// starts HTTP and (optionally) the scheduler, and shuts down cleanly on SIGTERM/SIGINT.
import { createApp } from './app.js';
import { loadConfig } from './core/config.js';
import { assertApplicationRole, createDbClient, inspectDatabaseRole } from './core/db/client.js';
import { createLogger, errorFields } from './core/logger.js';
import { createScheduler } from './core/scheduler/scheduler.js';
import { createAuthModule } from './modules/auth/index.js';
import { auditPinJob } from './modules/audit/index.js';
import { buildIntegrationApi, buildModuleRoutes } from './modules/index.js';
import {
  followUpJob,
  outboxSenderJob,
  reportPeriodJob,
  webhookTargetFrom,
} from './modules/notifications/index.js';
import { retentionJob } from './modules/ops/index.js';
import { reviewFlagJob } from './modules/requests/index.js';

const main = async () => {
  const config = loadConfig(process.env);
  const logger = createLogger(config.LOG_LEVEL, { service: 'naqsh-api' });
  const db = createDbClient(config.DATABASE_URL);
  const role = await inspectDatabaseRole(db);
  assertApplicationRole(role);

  const scheduler = createScheduler({ connectionString: config.DATABASE_URL, logger });
  // Jobs are registered here by the phases that own them (B1, N1, N2, D3).
  scheduler.register(reviewFlagJob({ db, logger, config }));
  scheduler.register(auditPinJob({ db, logger, config }));
  scheduler.register(retentionJob({ db, logger }));
  // N1 outbox sender (§12.7). Idle until N8N_WEBHOOK_URL/SECRET/TOKEN are set (validated here).
  if (!webhookTargetFrom(config)) logger.warn('outbox sender idle: N8N_WEBHOOK_URL not set');
  scheduler.register(outboxSenderJob({ db, logger, config }));
  // N2 generators (§12.2-12.4): reminders, escalation, delegation notices, report periods.
  scheduler.register(followUpJob({ db, logger, config }));
  scheduler.register(reportPeriodJob({ db, logger, config }));
  if (config.SCHEDULER_ENABLED) scheduler.start();

  const core = { db, config, logger, now: () => new Date() };
  const auth = createAuthModule(core);
  if (!auth.deps.mailer.enabled) {
    logger.warn('auth email disabled: RESEND_API_KEY / MAIL_FROM not set (ND-21 fallback)');
  }
  const app = createApp(core, {
    routes: buildModuleRoutes(core, auth.routes),
    integrationRouter: buildIntegrationApi(core),
  });
  const server = app.listen(config.PORT, () => {
    logger.info('API listening', { port: config.PORT, databaseRole: role.role });
  });

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { signal });
    server.close(() => {
      void Promise.allSettled([scheduler.stop(), db.$disconnect()]).then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
};

main().catch((error: unknown) => {
  // Config and role errors name the problem, never a secret or the connection string.
  process.stderr.write(
    `${JSON.stringify({ level: 'error', message: 'startup failed', ...errorFields(error) })}\n`,
  );
  process.exit(1);
});
