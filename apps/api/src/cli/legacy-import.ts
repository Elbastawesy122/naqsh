// D2 import command (§20.1). Reads the EX-10 workbook read-only and prints the reconciliation report.
//
//   node dist/legacy-import.js --file <path.xlsx> --dry-run       report only, no database needed
//   node dist/legacy-import.js --file <path.xlsx>                 import (refused unless reconciled)
//   node dist/legacy-import.js --storage-key <key>                read the file from the files bucket
//
// Never modifies the source. Writing needs DATABASE_URL (the naqsh_app login role). A second run of
// the same file is a no-op (import_batches.source_sha256 and legacy rows' row_hash are unique).
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig } from '../core/config.js';
import { newCorrelationId } from '../core/context.js';
import { assertApplicationRole, createDbClient, inspectDatabaseRole } from '../core/db/client.js';
import { createStorage } from '../core/index.js';
import { applyImport, planImport } from '../modules/legacy/index.js';

const main = async () => {
  const { values } = parseArgs({
    options: {
      file: { type: 'string' },
      'storage-key': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
    strict: true,
  });
  let buf: Buffer;
  let name: string;
  if (values.file) {
    buf = readFileSync(values.file);
    name = basename(values.file);
  } else if (values['storage-key']) {
    const config = loadConfig(process.env);
    buf = (await createStorage(config).get(values['storage-key'])).body;
    name = basename(values['storage-key']);
  } else {
    throw new Error(
      'Usage: legacy-import (--file <path> | --storage-key <key>) [--dry-run] [--json]',
    );
  }
  const plan = planImport(buf, name);
  const r = plan.report;
  if (values.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else {
    process.stdout.write(
      [
        `Source ${r.sourceFileName} sha256 ${r.sourceSha256}`,
        `Rows ${String(r.rowCount)} / expected ${String(r.expectedRows)}`,
        `Total ${r.totalAmount} SAR / expected ${r.expectedTotal}`,
        `Amount forms ${JSON.stringify(r.amountForms)}`,
        `Approximate (k / ألف) rows: ${String(r.approximateAmounts.length)}; rounded float cells: ${String(r.roundedAmounts.length)}; unreadable: ${String(r.unreadableAmounts.length)}`,
        `Duplicate candidate pairs: ${r.duplicatePairs.map((p) => p.join('/')).join(', ')}`,
        `Flags ${JSON.stringify(r.flagCounts)}`,
        `Reconciled: ${r.reconciled ? 'YES' : 'NO'}${r.problems.length ? ` (${r.problems.join(' | ')})` : ''}`,
        '',
      ].join('\n'),
    );
  }
  if (values['dry-run']) return;
  const config = loadConfig(process.env);
  const db = createDbClient(config.DATABASE_URL);
  try {
    assertApplicationRole(await inspectDatabaseRole(db));
    const result = await applyImport(db, plan, {
      correlationId: newCorrelationId(),
      now: new Date(),
    });
    process.stdout.write(`Import: ${JSON.stringify(result)}\n`);
    if (result.status === 'refused') process.exitCode = 2;
  } finally {
    await db.$disconnect();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(
    `legacy-import failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
