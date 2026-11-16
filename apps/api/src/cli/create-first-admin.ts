// One-time command: create the first Admin and issue its invitation (F3, §14.1, §4.2).
//
//   node dist/create-first-admin.js --email admin@company.example --name "الاسم الكامل"
//
// - Refuses unless the users table is empty (so it can never add a second admin or a backdoor).
// - Connects with DATABASE_URL (the naqsh_app login role, like the API) and passes the same
//   privileged-role guard.
// - Sends the invitation by email when Resend is configured. It ALSO prints the one-time link to
//   this terminal, once, for out-of-band delivery while no company mail domain exists (ND-21,
//   EX-08). Treat the printed link as a secret: it expires after INVITATION_TTL_HOURS and works
//   once. Nothing else (no password, no secret) is printed.
import { parseArgs } from 'node:util';

import { loadConfig } from '../core/config.js';
import { newCorrelationId } from '../core/context.js';
import { assertApplicationRole, createDbClient, inspectDatabaseRole } from '../core/db/client.js';
import { createLogger } from '../core/logger.js';
import { createFirstAdmin, mailerFromConfig, templates } from '../modules/auth/index.js';

const main = async () => {
  const { values } = parseArgs({
    options: { email: { type: 'string' }, name: { type: 'string' } },
    strict: true,
  });
  const email = values.email?.trim().toLowerCase();
  const fullName = values.name?.trim();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !fullName) {
    throw new Error('Usage: create-first-admin --email <address> --name <full name>');
  }

  const config = loadConfig(process.env);
  const logger = createLogger(config.LOG_LEVEL, { service: 'naqsh-first-admin' });
  const db = createDbClient(config.DATABASE_URL);
  try {
    assertApplicationRole(await inspectDatabaseRole(db));
    const result = await createFirstAdmin(
      { db, config },
      { email, fullName },
      newCorrelationId(),
      new Date(),
    );
    const mailer = mailerFromConfig(config, logger);
    const hours = config.INVITATION_TTL_HOURS;
    const emailed = await mailer.send(templates.invitation(email, fullName, result.link, hours));
    process.stdout.write(
      [
        `First admin created (user id ${result.userId}). Email sent: ${emailed ? 'yes' : 'no'}.`,
        `One-time invitation link (valid until ${result.expiresAt.toISOString()}):`,
        result.link,
        '',
      ].join('\n'),
    );
  } finally {
    await db.$disconnect();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(
    `create-first-admin failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
