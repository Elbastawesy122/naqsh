#!/usr/bin/env node
// Runs n8n natively through Node.js (no Docker) against the local PostgreSQL. Owned by F0.
//
//   pnpm dev:n8n
//
// * Version: the tag pinned in docker-compose.yml, so local, CI and later Railway use the same n8n.
// * Data: %LOCALAPPDATA%\naqsh-dev\n8n (outside the repo), database from .env (N8N_DB*).
// * Local only: binds to localhost and never points at Railway or any production resource.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { devHome, fail, loadLocalEnv, optional, pinnedN8nVersion, required } from './env.mjs';

loadLocalEnv();

const version = pinnedN8nVersion();
const env = {
  ...process.env,
  DB_TYPE: 'postgresdb',
  DB_POSTGRESDB_HOST: 'localhost',
  DB_POSTGRESDB_PORT: optional('POSTGRES_PORT', '5432'),
  DB_POSTGRESDB_DATABASE: optional('N8N_DB', 'n8n'),
  DB_POSTGRESDB_USER: optional('N8N_DB_USER', 'n8n'),
  DB_POSTGRESDB_PASSWORD: required('N8N_DB_PASSWORD'),
  N8N_ENCRYPTION_KEY: required('N8N_ENCRYPTION_KEY'),
  N8N_USER_FOLDER: optional('N8N_USER_FOLDER', join(devHome(), 'n8n')),
  N8N_HOST: 'localhost',
  N8N_LISTEN_ADDRESS: '127.0.0.1',
  N8N_PORT: optional('N8N_PORT', '5678'),
  N8N_PROTOCOL: 'http',
  N8N_SECURE_COOKIE: 'false',
  N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: 'true',
  N8N_DIAGNOSTICS_ENABLED: 'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  N8N_PERSONALIZATION_ENABLED: 'false',
  GENERIC_TIMEZONE: optional('GENERIC_TIMEZONE', 'Asia/Riyadh'),
};

console.log(
  `Starting n8n ${version} on http://localhost:${env.N8N_PORT} (data: ${env.N8N_USER_FOLDER})`,
);

// npx downloads the pinned version once into the npm cache; nothing is installed globally.
// A single command string: `version` is validated as digits and dots (pinnedN8nVersion), so nothing
// user-controlled reaches the shell. A shell is needed because npx is a .cmd shim on Windows.
const child = spawn(`npx --yes n8n@${version} start`, { stdio: 'inherit', env, shell: true });
child.on('error', (error) => fail(`could not start n8n: ${error.message}`));
child.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
