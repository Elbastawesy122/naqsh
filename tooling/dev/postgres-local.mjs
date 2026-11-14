#!/usr/bin/env node
// Native PostgreSQL 18 for local development without Docker. Owned by F0.
//
//   pnpm dev:postgres init     create the local cluster (once)
//   pnpm dev:postgres start    start it (localhost only)
//   pnpm dev:postgres setup    create the app DB and the isolated n8n DB/role (idempotent)
//   pnpm dev:postgres check    show version and databases
//   pnpm dev:postgres status | stop
//
// The cluster lives outside the repo (default %LOCALAPPDATA%\naqsh-dev\pgdata) and listens on localhost only.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { devHome, fail, loadLocalEnv, optional, repoRoot, required } from './env.mjs';

loadLocalEnv();

const exe = process.platform === 'win32' ? '.exe' : '';
const pgBin = optional('PG_BIN', join(devHome(), 'pgsql-18.6', 'pgsql', 'bin'));
const pgData = optional('NAQSH_PGDATA', join(devHome(), 'pgdata'));
const port = optional('POSTGRES_PORT', '5432');
const superuser = optional('POSTGRES_SUPERUSER', 'postgres');
const bin = (name) => join(pgBin, name + exe);

function run(tool, args, env = {}, stdio = 'inherit') {
  const result = spawnSync(bin(tool), args, {
    stdio,
    env: { ...process.env, ...env },
  });
  if (result.error) fail(`${tool}: ${result.error.message}`);
  return result.status ?? 1;
}

function mustRun(tool, args, env, stdio) {
  const status = run(tool, args, env, stdio);
  if (status !== 0) fail(`${tool} exited with code ${status}`);
}

if (!existsSync(bin('pg_ctl'))) {
  fail(
    `PostgreSQL binaries not found in ${pgBin}. See docs/CONTRIBUTING.md (native PostgreSQL) or set PG_BIN.`,
  );
}

const superEnv = () => ({ PGPASSWORD: required('POSTGRES_SUPERUSER_PASSWORD') });
const command = process.argv[2] ?? 'status';

switch (command) {
  case 'init': {
    if (existsSync(join(pgData, 'PG_VERSION'))) fail(`A cluster already exists in ${pgData}.`);
    const tmp = mkdtempSync(join(tmpdir(), 'naqsh-pg-'));
    const pwfile = join(tmp, 'pw');
    writeFileSync(pwfile, required('POSTGRES_SUPERUSER_PASSWORD'), { mode: 0o600 });
    try {
      mustRun('initdb', [
        '-D',
        pgData,
        '-U',
        superuser,
        `--pwfile=${pwfile}`,
        '--auth=scram-sha-256',
        '--encoding=UTF8',
        '--locale-provider=builtin',
        '--builtin-locale=C.UTF-8',
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    appendFileSync(
      join(pgData, 'postgresql.conf'),
      `\n# Naqsh local development (tooling/dev/postgres-local.mjs)\nlisten_addresses = 'localhost'\nport = ${port}\n`,
    );
    console.log(
      `✔ Cluster created in ${pgData}. Next: pnpm dev:postgres start && pnpm dev:postgres setup`,
    );
    break;
  }
  case 'start':
    // stdio 'ignore': on Windows the server would otherwise inherit (and hold open) this console.
    // -t 300: after an unclean shutdown (power loss) crash recovery can take well over pg_ctl's
    // default 60 s wait; without it `start` reports failure while the server is still recovering.
    mustRun(
      'pg_ctl',
      ['-D', pgData, '-l', join(pgData, 'server.log'), '-w', '-t', '300', 'start'],
      {},
      'ignore',
    );
    console.log(`✔ PostgreSQL started on localhost:${port} (log: ${join(pgData, 'server.log')})`);
    break;
  case 'stop':
    mustRun('pg_ctl', ['-D', pgData, '-m', 'fast', '-w', 'stop']);
    break;
  case 'status':
    process.exit(run('pg_ctl', ['-D', pgData, 'status']));
    break;
  case 'setup':
    mustRun(
      'psql',
      [
        '-h',
        'localhost',
        '-p',
        port,
        '-U',
        superuser,
        '-d',
        'postgres',
        '-v',
        `app_db=${optional('NAQSH_APP_DB', 'naqsh_dev')}`,
        '-v',
        `n8n_db=${optional('N8N_DB', 'n8n')}`,
        '-v',
        `n8n_user=${optional('N8N_DB_USER', 'n8n')}`,
        '-v',
        `n8n_password=${required('N8N_DB_PASSWORD')}`,
        '-f',
        join(repoRoot, 'tooling', 'dev', 'postgres', 'sql', 'create-local-databases.sql'),
      ],
      superEnv(),
    );
    console.log('✔ Local databases are ready.');
    break;
  case 'check':
    mustRun(
      'psql',
      [
        '-h',
        'localhost',
        '-p',
        port,
        '-U',
        superuser,
        '-d',
        'postgres',
        '-X',
        '-A',
        '-t',
        '-c',
        "SELECT 'server_version=' || current_setting('server_version')",
        '-c',
        "SELECT 'database=' || datname FROM pg_database WHERE NOT datistemplate ORDER BY 1",
      ],
      superEnv(),
    );
    break;
  default:
    fail(`Unknown command "${command}". Use: init | start | setup | check | status | stop`);
}
