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

  // --- F3 authentication (§14.2, §14.4, §14.5) ---
  /**
   * The browser-facing origin (the Vercel URL, §14.4). Used for the CSRF Origin check and to build
   * the links in invitation and reset emails. Comma-separated to allow a second origin (e.g. a
   * custom domain later); the first one is used for links.
   */
  APP_ORIGINS: z
    .string()
    .min(1)
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin !== ''),
    )
    .pipe(
      z
        .array(
          z.url().refine((origin) => new URL(origin).origin === origin, 'must be a bare origin'),
        )
        .min(1),
    ),
  /** HMAC key for session-bound CSRF tokens and hashed email OTPs (domain-separated). */
  AUTH_SECRET: z.string().min(32, 'AUTH_SECRET must be at least 32 characters'),
  /** AES-256-GCM key for TOTP secrets at rest: base64 of exactly 32 bytes (§14.5 separate key). */
  TOTP_ENCRYPTION_KEY: z
    .string()
    .refine(
      (value) => Buffer.from(value, 'base64').length === 32,
      'TOTP_ENCRYPTION_KEY must be base64 of 32 bytes',
    ),
  /** Resend API key (D-49). Optional: without it, auth emails are not sent (ND-21 fallback). */
  RESEND_API_KEY: z.string().min(1).optional(),
  /** Sender address for auth emails, e.g. `Naqsh <no-reply@mail.example.com>` (EX-08). */
  MAIL_FROM: z.string().min(3).optional(),
  /** Validity of an invitation link (hours) and a password-reset link (minutes). */
  INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(72),
  RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  /**
   * Stricter limits on login, OTP and recovery (§14.2, CFG-10; in memory only, D-42). §16.3 gives
   * no numbers yet, so these defaults are operational values pending owner confirmation.
   */
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(15 * 60_000),
  AUTH_RATE_LIMIT_PER_EMAIL: z.coerce.number().int().min(1).default(10),
  AUTH_RATE_LIMIT_PER_CLIENT: z.coerce.number().int().min(1).default(30),

  // --- B2 file storage (§10.2, D-51) ---
  /** `s3` (Railway Storage Bucket; required in production) or `filesystem` (local only). */
  STORAGE_DRIVER: z.enum(['s3', 'filesystem']).default('filesystem'),
  /** Directory for the filesystem driver (development and tests). */
  STORAGE_DIR: z.string().min(1).default('.storage'),
  /** S3-compatible endpoint of the private `files` bucket, e.g. the Railway bucket endpoint. */
  STORAGE_ENDPOINT: z.url().optional(),
  STORAGE_REGION: z.string().min(1).default('auto'),
  STORAGE_BUCKET: z.string().min(1).optional(),
  STORAGE_ACCESS_KEY_ID: z.string().min(1).optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  STORAGE_FORCE_PATH_STYLE: booleanFlag,

  // --- Demo environment (owner decision 2026-11-17): open signup with a chosen role ---
  /**
   * Public self-registration with ANY selected role, active at once (MFA still enrolled at first
   * sign-in). For the demonstration deployment only. Must be false for institutional use.
   */
  DEMO_OPEN_SIGNUP: booleanFlag,
  /** Roles offered at demo signup (comma-separated Role values); empty = every role. */
  DEMO_SIGNUP_ROLES: z
    .string()
    .optional()
    .transform((value) =>
      (value ?? '')
        .split(',')
        .map((role) => role.trim())
        .filter((role) => role !== ''),
    ),

  // --- §14.4 upload fallback (T-05) ---
  /** Public origin of this API (Railway URL) for direct uploads; unset = same-origin uploads only. */
  UPLOAD_PUBLIC_ORIGIN: z
    .url()
    .refine((origin) => new URL(origin).origin === origin, 'must be a bare origin')
    .optional(),

  // --- D2 historical data (§20.2) ---
  /** WhatsApp evidence on legacy requests: off until the legal review EX-12 is cleared. */
  LEGACY_EVIDENCE_ENABLED: booleanFlag,

  // --- AI1 (§13.2, I5) ---
  /**
   * AI release gate. Off: no capability can be enabled or run, whatever its switch says. Turn on
   * only after I5 (EX-13 provider terms reviewed, EX-18 monthly cost cap approved).
   */
  AI_CAPABILITIES_RELEASED: booleanFlag,
  /** EX-18: global monthly AI spending cap in USD across every capability (hard stop). */
  AI_GLOBAL_MONTHLY_CAP_USD: z
    .string()
    .regex(/^d{1,6}(.d{1,4})?$/)
    .default('0'),
  /** WF-07 webhook (assistant), signed like WF-01; unset = the assistant is unavailable. */
  N8N_ASSISTANT_WEBHOOK_URL: z.url().optional(),

  // --- OD-7: daily backup inside the API service (no separate Railway cron service) ---
  /** Spawns `backup.js run-if-due` every 15 min (needs pg_dump 18 and BACKUP_STORAGE_*). */
  BACKUP_IN_PROCESS: booleanFlag,

  // --- N1 n8n integration (§12.6, §12.7, ADR-N1-01) ---
  /** WF-01 production webhook URL. Without it the outbox sender stays idle (events wait PENDING). */
  N8N_WEBHOOK_URL: z
    .url()
    .refine(
      (value) => {
        const url = new URL(value);
        return (
          url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        );
      },
      { message: 'N8N_WEBHOOK_URL must use https (http only for a local host)' },
    )
    .optional(),
  /** HMAC-SHA256 key for `x-naqsh-signature` over `${timestamp}.${body}` (§12.6). */
  N8N_WEBHOOK_SECRET: z
    .string()
    .min(32, 'N8N_WEBHOOK_SECRET must be at least 32 characters')
    .optional(),
  /** Value of `x-naqsh-webhook-token`, checked by WF-01's n8n Header Auth credential (ND-34). */
  N8N_WEBHOOK_TOKEN: z
    .string()
    .min(32, 'N8N_WEBHOOK_TOKEN must be at least 32 characters')
    .optional(),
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
