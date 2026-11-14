// Shared helpers for the native (Docker-free) local development scripts. Owned by F0.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Loads <repo>/.env into process.env (variables already set in the shell win). */
export function loadLocalEnv() {
  const file = join(repoRoot, '.env');
  if (!existsSync(file)) {
    fail('Missing .env. Copy .env.example to .env and replace every CHANGE_ME value.');
  }
  process.loadEnvFile(file);
}

/** Returns a required variable, refusing empty values and unreplaced CHANGE_ME placeholders. */
export function required(name) {
  const value = process.env[name];
  if (!value || value.trim() === '' || value.includes('CHANGE_ME')) {
    fail(`${name} is not set in .env (or still contains CHANGE_ME).`);
  }
  return value;
}

export function optional(name, fallback) {
  const value = process.env[name];
  return value && value.trim() !== '' ? value : fallback;
}

/** Base folder for local tool installs and data, outside the repository. */
export function devHome() {
  const base = process.env['LOCALAPPDATA'] ?? join(homedir(), '.local', 'share');
  return join(base, 'naqsh-dev');
}

/** The n8n version pinned in docker-compose.yml (single source of truth). */
export function pinnedN8nVersion() {
  const compose = readFileSync(join(repoRoot, 'docker-compose.yml'), 'utf8');
  const match = /image:\s*docker\.n8n\.io\/n8nio\/n8n:(\d+\.\d+\.\d+)\s*$/m.exec(compose);
  if (!match?.[1]) fail('Could not find a pinned n8n image tag in docker-compose.yml.');
  return match[1];
}

export function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}
