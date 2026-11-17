// Outbox background sender (N1, §12.7, D-48). Dispatches due `outbox_events` rows to WF-01.
//
// - Runs every 5 s as a scheduler job (one run at a time across instances: advisory lock).
// - Picks due rows with FOR UPDATE SKIP LOCKED in one UPDATE that also leases them (next_attempt_at
//   pushed forward), then sends OUTSIDE any transaction, so no row lock is held during HTTP.
//   A crashed run leaves leased rows; they become due again when the lease ends.
// - 2xx = DISPATCHED. Anything else (status, timeout, network) = RETRYING on the CFG-11 schedule,
//   until the event is older than CFG-11.max_event_age_hours (counted from retry_since or
//   created_at): then DEAD, plus an in-app notice to every active Admin written directly by the
//   backend, never through n8n (§12.7 step 3).
// - Events past expires_at become EXPIRED and are never sent (stale reminders, §12.7).
// - The request body is exactly the stored envelope. Headers: HMAC signature over
//   `${timestamp}.${body}`, the event id, and the ND-34 header token (ADR-N1-01).
// - Errors are recorded without response bodies or headers, so no secret reaches the database.
import { createHmac } from 'node:crypto';

import { WEBHOOK_SIGNATURE, WEBHOOK_TOKEN_HEADER } from '@naqsh/contracts';

import {
  activeUsersWithRoles,
  type Config,
  type Db,
  getSettings,
  type JobDefinition,
  type Logger,
  notifyUsers,
  type Prisma,
  withTransaction,
} from '../../core/index.js';

export const SENDER_INTERVAL_MS = 5_000;
export const SENDER_TIMEOUT_MS = 15_000;
export const SENDER_BATCH_SIZE = 20;
/** Lease on picked rows: longer than a full batch of timeouts, so a live run is never overtaken. */
export const SENDER_LEASE_MS = SENDER_BATCH_SIZE * SENDER_TIMEOUT_MS + 60_000;

export interface WebhookTarget {
  readonly url: string;
  readonly secret: string;
  readonly token: string;
}

/** The WF-01 target from config, or undefined when the integration is not configured. */
export const webhookTargetFrom = (
  config: Pick<Config, 'N8N_WEBHOOK_URL' | 'N8N_WEBHOOK_SECRET' | 'N8N_WEBHOOK_TOKEN'>,
): WebhookTarget | undefined => {
  const { N8N_WEBHOOK_URL: url, N8N_WEBHOOK_SECRET: secret, N8N_WEBHOOK_TOKEN: token } = config;
  if (!url && !secret && !token) return undefined;
  if (!url || !secret || !token) {
    throw new Error(
      'Invalid API configuration: N8N_WEBHOOK_URL, N8N_WEBHOOK_SECRET and N8N_WEBHOOK_TOKEN must be set together',
    );
  }
  return { url, secret, token };
};

/** `sha256=<hex>` over `${timestamp}.${rawBody}` (§12.6). */
export const signWebhook = (secret: string, timestamp: string, rawBody: string): string =>
  `sha256=${createHmac('sha256', secret)
    .update(WEBHOOK_SIGNATURE.signedPayload(timestamp, rawBody), 'utf8')
    .digest('hex')}`;

/** Seconds to wait after the `attempt`-th failed attempt (1-based), per CFG-11. */
export const retryDelaySeconds = (
  attempt: number,
  schedule: readonly number[],
  steadySeconds: number,
): number => schedule[attempt - 1] ?? steadySeconds;

export type FetchLike = (url: string, init: RequestInit) => Promise<{ status: number }>;

export interface SenderDeps {
  readonly db: Db;
  readonly logger: Logger;
  readonly target: WebhookTarget | undefined;
  readonly fetch: FetchLike;
  readonly now: () => Date;
}

export interface SenderRunResult {
  readonly expired: number;
  readonly dispatched: number;
  readonly retrying: number;
  readonly dead: number;
}

interface DueRow {
  id: string;
  event_id: string;
  event_type: string;
  payload: unknown;
  attempts: number;
  created_at: Date;
  retry_since: Date | null;
}

// Duck-typed: fetch errors can come from another realm (not instanceof Error).
const describeFailure = (error: unknown): string => {
  if (typeof error === 'object' && error !== null && 'name' in error && 'message' in error) {
    const { name, message } = error;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return `timeout after ${String(SENDER_TIMEOUT_MS / 1000)}s`;
    }
    const cause = (error as { cause?: { code?: unknown } }).cause;
    const code = typeof cause?.code === 'string' ? ` (${cause.code})` : '';
    return `${String(name)}: ${String(message)}`.slice(0, 300) + code;
  }
  return 'unknown error';
};

const send = async (
  deps: SenderDeps,
  target: WebhookTarget,
  row: DueRow,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  const body = JSON.stringify(row.payload);
  const timestamp = String(Math.floor(deps.now().getTime() / 1000));
  try {
    const response = await deps.fetch(target.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [WEBHOOK_SIGNATURE.timestampHeader]: timestamp,
        [WEBHOOK_SIGNATURE.signatureHeader]: signWebhook(target.secret, timestamp, body),
        [WEBHOOK_SIGNATURE.eventIdHeader]: row.event_id,
        [WEBHOOK_TOKEN_HEADER]: target.token,
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(SENDER_TIMEOUT_MS),
    });
    if (response.status >= 200 && response.status < 300) return { ok: true };
    return { ok: false, error: `HTTP ${String(response.status)} from WF-01` };
  } catch (error) {
    return { ok: false, error: describeFailure(error) };
  }
};

const ACTIVE = ['PENDING', 'RETRYING'] as const;

/** One sender pass. Exported for tests and the scheduler job. */
export const dispatchDueEvents = async (deps: SenderDeps): Promise<SenderRunResult> => {
  const result = { expired: 0, dispatched: 0, retrying: 0, dead: 0 };
  const { target } = deps;
  if (!target) return result;
  const now = deps.now();

  result.expired = (
    await deps.db.outboxEvent.updateMany({
      where: { status: { in: [...ACTIVE] }, expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    })
  ).count;

  const leaseUntil = new Date(now.getTime() + SENDER_LEASE_MS);
  const due = await deps.db.$queryRaw<DueRow[]>`
    UPDATE "outbox_events" SET "next_attempt_at" = ${leaseUntil}
    WHERE "id" IN (
      SELECT "id" FROM "outbox_events"
      WHERE "status" IN ('PENDING', 'RETRYING') AND "next_attempt_at" <= ${now}
      ORDER BY "next_attempt_at", "id"
      LIMIT ${SENDER_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "event_id", "event_type", "payload", "attempts", "created_at", "retry_since"`;
  if (due.length === 0) return result;

  const settings = await getSettings(
    deps.db,
    ['CFG-11.retry_schedule_seconds', 'CFG-11.steady_retry_seconds', 'CFG-11.max_event_age_hours'],
    deps.logger,
  );
  const maxAgeMs = settings['CFG-11.max_event_age_hours'] * 3_600_000;

  // Sequential on purpose: WF-01 runs on a small Railway instance; the lease covers the batch.
  for (const row of due) {
    const outcome = await send(deps, target, row);
    const finishedAt = deps.now();
    const attempts = row.attempts + 1;
    // Guard on status: an Admin action in between must not be overwritten.
    const where: Prisma.OutboxEventWhereInput = { id: row.id, status: { in: [...ACTIVE] } };
    if (outcome.ok) {
      await deps.db.outboxEvent.updateMany({
        where,
        data: { status: 'DISPATCHED', attempts, dispatchedAt: finishedAt, lastError: null },
      });
      result.dispatched += 1;
      continue;
    }
    const windowStart = row.retry_since ?? row.created_at;
    if (finishedAt.getTime() - windowStart.getTime() >= maxAgeMs) {
      const marked = await withTransaction(deps.db, async (tx) => {
        const { count } = await tx.outboxEvent.updateMany({
          where,
          data: { status: 'DEAD', attempts, lastError: outcome.error },
        });
        if (count === 1) {
          await notifyUsers(tx, await activeUsersWithRoles(tx, ['ADMIN']), {
            type: 'integration.event_dead',
            title: `تعذّر توصيل إشعار (${row.event_type}) بعد كل المحاولات. راجع شاشة التكامل.`,
            link: '/admin/integration',
            priority: 'URGENT',
            now: finishedAt,
          });
        }
        return count;
      });
      result.dead += marked;
      deps.logger.error('outbox event dead', {
        eventId: row.event_id,
        eventType: row.event_type,
        attempts,
        lastError: outcome.error,
      });
      continue;
    }
    const delay = retryDelaySeconds(
      attempts,
      settings['CFG-11.retry_schedule_seconds'],
      settings['CFG-11.steady_retry_seconds'],
    );
    await deps.db.outboxEvent.updateMany({
      where,
      data: {
        status: 'RETRYING',
        attempts,
        lastError: outcome.error,
        nextAttemptAt: new Date(finishedAt.getTime() + delay * 1000),
      },
    });
    result.retrying += 1;
    deps.logger.warn('outbox dispatch failed, will retry', {
      eventId: row.event_id,
      attempts,
      retryInSeconds: delay,
      error: outcome.error,
    });
  }
  deps.logger.info('outbox sender pass', result);
  return result;
};

export const outboxSenderJob = (deps: {
  db: Db;
  logger: Logger;
  config: Pick<Config, 'N8N_WEBHOOK_URL' | 'N8N_WEBHOOK_SECRET' | 'N8N_WEBHOOK_TOKEN'>;
  fetch?: FetchLike;
}): JobDefinition => {
  const target = webhookTargetFrom(deps.config);
  return {
    name: 'notifications.outbox-sender',
    intervalMs: SENDER_INTERVAL_MS,
    run: async ({ logger }) => {
      await dispatchDueEvents({
        db: deps.db,
        logger,
        target,
        fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
        now: () => new Date(),
      });
    },
  };
};
