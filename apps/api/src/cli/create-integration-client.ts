// Issue an n8n service key (N1, §12.6). Only the SHA-256 hash is stored; the key is printed once,
// to this terminal, to be pasted straight into the n8n credential "Naqsh Integration API"
// (Header Auth: `Authorization: Bearer <key>`). Never commit or log it.
//
//   node dist/create-integration-client.js --name n8n --scopes deliveries,reports:read,...
//   node dist/create-integration-client.js --revoke n8n
//
// Uses DATABASE_URL (the naqsh_app role) and the same privileged-role guard as the API.
import { parseArgs } from 'node:util';

import { IntegrationScope } from '@naqsh/contracts';

import { loadConfig } from '../core/config.js';
import { assertApplicationRole, createDbClient, inspectDatabaseRole } from '../core/db/client.js';
import { createIntegrationClient } from '../modules/notifications/index.js';

const main = async () => {
  const { values } = parseArgs({
    options: {
      name: { type: 'string' },
      scopes: { type: 'string' },
      revoke: { type: 'string' },
    },
    strict: true,
  });
  const config = loadConfig(process.env);
  const db = createDbClient(config.DATABASE_URL);
  try {
    assertApplicationRole(await inspectDatabaseRole(db));
    if (values.revoke) {
      const { count } = await db.integrationClient.updateMany({
        where: { name: values.revoke, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      process.stdout.write(`Revoked ${String(count)} active key(s) named "${values.revoke}".\n`);
      return;
    }
    const name = values.name?.trim();
    const scopes = (values.scopes ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!name || scopes.length === 0) {
      throw new Error('Usage: create-integration-client --name <name> --scopes <scope,...>');
    }
    const parsed = scopes.map((scope) => IntegrationScope.parse(scope));
    const { id, key } = await createIntegrationClient(db, { name, scopes: parsed });
    process.stdout.write(
      [
        `Integration client "${name}" created (id ${id}), scopes: ${parsed.join(', ')}.`,
        'Service key (shown once; store it only in the n8n credential):',
        key,
        '',
      ].join('\n'),
    );
  } finally {
    await db.$disconnect();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'failed'}\n`);
  process.exit(1);
});
