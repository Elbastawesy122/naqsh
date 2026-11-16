// Stricter limits on login, OTP and recovery (F3, §14.2, CFG-10, D-42).
//
// Counted per email address and per client address, in process memory only: nothing is written
// to the database or logs (D-42: no IP address is stored). Fixed windows; stale buckets are swept
// lazily. Per instance: with N instances the effective limit is N× (documented limitation, F2).
import { AppError } from '../../core/index.js';

export interface AuthRateLimiterOptions {
  readonly windowMs: number;
  readonly perEmail: number;
  readonly perClient: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export interface AuthRateLimiter {
  /** Counts one attempt for this action; throws RATE_LIMITED when a limit is exceeded. */
  hit(
    action: string,
    keys: { email?: string | undefined; client?: string | undefined },
    now: Date,
  ): void;
}

export const createAuthRateLimiter = (options: AuthRateLimiterOptions): AuthRateLimiter => {
  const buckets = new Map<string, Bucket>();
  let lastSweep = 0;

  const sweep = (at: number) => {
    if (at - lastSweep < options.windowMs) return;
    lastSweep = at;
    for (const [key, bucket] of buckets) if (bucket.resetAt <= at) buckets.delete(key);
  };

  const count = (key: string, limit: number, at: number): boolean => {
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= at) {
      buckets.set(key, { count: 1, resetAt: at + options.windowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= limit;
  };

  return {
    hit: (action, keys, now) => {
      const at = now.getTime();
      sweep(at);
      let allowed = true;
      if (keys.client)
        allowed = count(`${action}|c|${keys.client}`, options.perClient, at) && allowed;
      if (keys.email)
        allowed = count(`${action}|e|${keys.email.toLowerCase()}`, options.perEmail, at) && allowed;
      if (!allowed) throw new AppError('RATE_LIMITED');
    },
  };
};
