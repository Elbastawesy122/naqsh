// Environment configuration (F2, §16.1, §14.5). Validated once at startup with Zod; the process
// refuses to start on an invalid value. Secrets come from platform variables only (Railway,
// local .env), never from the repository, and are never logged.
//
// Operational business values (CFG-xx) are NOT here: they live in app_settings (§16.3).
import { z } from 'zod';

const booleanFlag = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true')
  .default(false);

// z.object strips unknown keys: process.env holds far more than the API's own variables.
export const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** Login role that is a member of naqsh_app (never the migrator or a superuser). */
  DATABASE_URL: z
    .string()
    .min(1)
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'DATABASE_URL must be a postgres URL'),
  /** Shared secret Vercel adds to every rewritten /api request (X-Origin-Secret, §14.4). */
  ORIGIN_SECRET: z.string().min(32, 'ORIGIN_SECRET must be at least 32 characters'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  /** General per-client request limit (in memory only, D-42). F3 adds stricter auth limits. */
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
  /** Starts the in-process scheduler (§16.2). Off for one-off commands and tests. */
  SCHEDULER_ENABLED: booleanFlag,
});

export type Config = z.infer<typeof ConfigSchema>;

const API_KEYS = Object.keys(ConfigSchema.shape) as (keyof Config)[];

/**
 * Parses the API's variables out of `env`. Throws an Error naming the invalid keys, never their
 * values (so a misconfigured secret is not echoed into the logs).
 */
export const loadConfig = (env: NodeJS.ProcessEnv): Config => {
  const picked = Object.fromEntries(
    API_KEYS.filter((key) => env[key] !== undefined && env[key] !== '').map((key) => [
      key,
      env[key],
    ]),
  );
  const result = ConfigSchema.safeParse(picked);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new Error(`Invalid API configuration:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
};
