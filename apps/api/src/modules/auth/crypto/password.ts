// Password hashing with Argon2id (F3, §14.1 "MD5 → Argon2id", §14.2, D-39).
//
// Uses Node's built-in `crypto.argon2` (Node ≥ 24.7), so no native add-on is needed. The stored
// value is a PHC string: `$argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt b64>$<hash b64>`, so
// parameters can be raised later and old hashes still verify (`needsRehash`).
//
// Parameters: OWASP Password Storage Cheat Sheet baseline for Argon2id (m=19 MiB, t=2, p=1).
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

import { isCommonPassword } from './common-passwords.js';

const argon2Async = promisify(argon2);

export interface Argon2Params {
  readonly memoryKiB: number;
  readonly passes: number;
  readonly parallelism: number;
}

export const DEFAULT_ARGON2: Argon2Params = { memoryKiB: 19_456, passes: 2, parallelism: 1 };
const SALT_BYTES = 16;
const TAG_BYTES = 32;

/** Minimum password length (§14.2); the F1 contract enforces the same at the HTTP edge. */
export const MIN_PASSWORD_LENGTH = 12;

const b64 = (buffer: Buffer) => buffer.toString('base64').replace(/=+$/, '');
const unb64 = (text: string) => Buffer.from(text, 'base64');

const derive = async (password: string, salt: Buffer, params: Argon2Params, tagLength: number) =>
  Buffer.from(
    await argon2Async('argon2id', {
      message: Buffer.from(password.normalize('NFKC'), 'utf8'),
      nonce: salt,
      parallelism: params.parallelism,
      tagLength,
      memory: params.memoryKiB,
      passes: params.passes,
    }),
  );

export const hashPassword = async (
  password: string,
  params: Argon2Params = DEFAULT_ARGON2,
): Promise<string> => {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, salt, params, TAG_BYTES);
  const { memoryKiB: m, passes: t, parallelism: p } = params;
  return `$argon2id$v=19$m=${String(m)},t=${String(t)},p=${String(p)}$${b64(salt)}$${b64(hash)}`;
};

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

interface ParsedHash {
  readonly params: Argon2Params;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

const parse = (stored: string): ParsedHash | undefined => {
  const match = PHC.exec(stored);
  if (!match) return undefined;
  const [, m, t, p, salt, hash] = match;
  return {
    params: { memoryKiB: Number(m), passes: Number(t), parallelism: Number(p) },
    salt: unb64(salt ?? ''),
    hash: unb64(hash ?? ''),
  };
};

/** Constant-time verification. An unparseable stored value never matches. */
export const verifyPassword = async (password: string, stored: string): Promise<boolean> => {
  const parsed = parse(stored);
  if (!parsed || parsed.hash.length < 16) return false;
  const candidate = await derive(password, parsed.salt, parsed.params, parsed.hash.length);
  return timingSafeEqual(candidate, parsed.hash);
};

export const needsRehash = (stored: string, params: Argon2Params = DEFAULT_ARGON2): boolean => {
  const parsed = parse(stored);
  return (
    !parsed ||
    parsed.params.memoryKiB < params.memoryKiB ||
    parsed.params.passes < params.passes ||
    parsed.params.parallelism !== params.parallelism
  );
};

/**
 * A fixed hash computed once, verified against when the email is unknown so a login for a missing
 * account costs the same time as a real one (no account enumeration by timing, §14.2).
 */
let dummyHash: Promise<string> | undefined;
export const verifyAgainstDummy = async (password: string): Promise<false> => {
  dummyHash ??= hashPassword(randomBytes(18).toString('base64'));
  await verifyPassword(password, await dummyHash);
  return false;
};

export type PasswordProblem = 'too_short' | 'too_long' | 'common' | 'contains_email';

/** §14.2: minimum length and the common-password list. Returns the first problem, if any. */
export const passwordProblem = (password: string, email?: string): PasswordProblem | undefined => {
  if (Array.from(password).length < MIN_PASSWORD_LENGTH) return 'too_short';
  if (password.length > 256) return 'too_long';
  if (isCommonPassword(password)) return 'common';
  const local = email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && password.toLowerCase().includes(local)) return 'contains_email';
  return undefined;
};
