// Audit viewer, integrity and protected export (D1, §11.2–§11.4; D-37, ND-25, ND-26).
//
// Read-only over audit_logs: nothing here updates or deletes an entry (the app role can't, and a
// trigger refuses it anyway). Verification and export are themselves audited (§11.1).
// - Query: filters by entity, actor and time, oldest first with a seq cursor.
// - Verify: the F2 hash-chain check over the whole log.
// - Export (Auditor, step-up): CSV + manifest with the exporter, time, seq range, row count and
//   the SHA-256 of the CSV bytes. Cells that a spreadsheet would run as a formula are neutralised.
// - Daily pin: the last hash goes to the outbox as `audit.daily_pin` for WF-03 to email the Auditor
//   and Senior Management (§11.3 layer 4); one event per Riyadh calendar day.
import { createHash } from 'node:crypto';

import type { AuditLogEntryDto, AuditQuery } from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  appUrl,
  type AuthSession,
  type Config,
  type Db,
  enqueueEvent,
  eventRecipientsWithRoles,
  type Logger,
  verifyAuditChain,
  withTransaction,
  writeAudit,
} from '../../core/index.js';

type Row = Awaited<ReturnType<Db['auditLog']['findFirstOrThrow']>>;

export const toEntryDto = (row: Row): z.input<typeof AuditLogEntryDto> => ({
  seq: row.seq.toString(),
  occurredAt: row.occurredAt.toISOString(),
  actorUserId: row.actorUserId,
  actorType: row.actorType,
  delegationId: row.delegationId,
  action: row.action,
  entityType: row.entityType,
  entityId: row.entityId,
  changes: row.changes as Record<string, unknown> | null,
  correlationId: row.correlationId,
  prevHash: row.prevHash,
  hash: row.hash,
});

// ------------------------------------------------------------------------------------------------
// Query
// ------------------------------------------------------------------------------------------------

export const queryAudit = async (db: Db, query: z.output<typeof AuditQuery>) => {
  const rows = await db.auditLog.findMany({
    where: {
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
      ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
      ...(query.from || query.to
        ? {
            occurredAt: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      ...(query.afterSeq === undefined ? {} : { seq: { gt: BigInt(query.afterSeq) } }),
    },
    orderBy: { seq: 'asc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(toEntryDto),
    nextAfterSeq: rows.length > query.limit && last ? last.seq.toString() : null,
  };
};

// ------------------------------------------------------------------------------------------------
// Verify
// ------------------------------------------------------------------------------------------------

export const verifyChain = async (db: Db, actor: AuthSession, correlationId: string, now: Date) => {
  const result = await verifyAuditChain(db);
  await withTransaction(db, (tx) =>
    writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'audit.chain_verified',
      entityType: 'audit_log',
      entityId: null,
      changes: { ...result },
      correlationId,
      occurredAt: now,
    }),
  );
  return result;
};

// ------------------------------------------------------------------------------------------------
// Export (D-37)
// ------------------------------------------------------------------------------------------------

/** One export holds at most this many entries; larger ranges are exported in parts. */
export const MAX_EXPORT_ROWS = 100_000;

const COLUMNS = [
  'seq',
  'occurred_at',
  'actor_type',
  'actor_user_id',
  'delegation_id',
  'action',
  'entity_type',
  'entity_id',
  'changes',
  'correlation_id',
  'prev_hash',
  'hash',
] as const;

/**
 * RFC 4180 cell. A value a spreadsheet would evaluate (=, +, -, @, tab, CR) gets a leading
 * apostrophe so opening the export can't run a formula (CSV injection).
 */
export const csvCell = (value: string | null): string => {
  if (value === null) return '';
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const csvLine = (row: Row) =>
  [
    row.seq.toString(),
    row.occurredAt.toISOString(),
    row.actorType,
    row.actorUserId,
    row.delegationId,
    row.action,
    row.entityType,
    row.entityId,
    row.changes === null ? null : JSON.stringify(row.changes),
    row.correlationId,
    row.prevHash,
    row.hash,
  ]
    .map(csvCell)
    .join(',');

export const exportAudit = async (
  db: Db,
  actor: AuthSession,
  input: { fromSeq?: number | undefined; toSeq?: number | undefined; reason: string },
  correlationId: string,
  now: Date,
) => {
  if (input.fromSeq !== undefined && input.toSeq !== undefined && input.fromSeq > input.toSeq) {
    throw new AppError('VALIDATION_FAILED', 'fromSeq must not exceed toSeq.', [
      { path: 'fromSeq', message: 'بداية النطاق بعد نهايته.' },
    ]);
  }
  const where = {
    seq: {
      ...(input.fromSeq === undefined ? {} : { gte: BigInt(input.fromSeq) }),
      ...(input.toSeq === undefined ? {} : { lte: BigInt(input.toSeq) }),
    },
  };
  const count = await db.auditLog.count({ where });
  if (count > MAX_EXPORT_ROWS) {
    throw new AppError(
      'RULE_VIOLATION',
      `At most ${String(MAX_EXPORT_ROWS)} entries per export; narrow the range.`,
      [{ path: 'toSeq', message: 'النطاق أكبر من الحد المسموح للتصدير الواحد؛ قسّمه.' }],
    );
  }
  const rows = await db.auditLog.findMany({ where, orderBy: { seq: 'asc' } });
  // BOM so spreadsheet programs read the Arabic text as UTF-8; the checksum covers it too.
  const csv = `﻿${[COLUMNS.join(','), ...rows.map(csvLine)].join('\r\n')}\r\n`;
  const sha256 = createHash('sha256').update(csv, 'utf8').digest('hex');
  const manifest = {
    exportedBy: actor.userId,
    exportedAt: now.toISOString(),
    fromSeq: rows[0]?.seq.toString() ?? String(input.fromSeq ?? 0),
    toSeq: rows.at(-1)?.seq.toString() ?? String(input.toSeq ?? 0),
    rowCount: rows.length,
    sha256,
  };
  await withTransaction(db, (tx) =>
    writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'audit.exported',
      entityType: 'audit_log',
      entityId: null,
      changes: { ...manifest, reason: input.reason },
      correlationId,
      occurredAt: now,
    }),
  );
  return { manifest, csv };
};

// ------------------------------------------------------------------------------------------------
// Daily pin (§11.3 layer 4)
// ------------------------------------------------------------------------------------------------

export interface PinDeps {
  readonly db: Db;
  readonly logger: Logger;
  readonly config: Pick<Config, 'APP_ORIGINS'>;
}

const riyadhDate = (now: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

/** Writes today's `audit.daily_pin` once (idempotent per Riyadh day). Returns whether it did. */
export const pinDailyHash = async (deps: PinDeps, now: Date): Promise<boolean> => {
  const last = await deps.db.auditLog.findFirst({ orderBy: { seq: 'desc' } });
  if (!last) return false;
  const verification = await verifyAuditChain(deps.db);
  const pinDate = riyadhDate(now);
  return withTransaction(deps.db, async (tx) => {
    const recipients = await eventRecipientsWithRoles(
      tx,
      ['AUDITOR', 'SENIOR_MANAGEMENT'],
      'audit_pin',
    );
    const event = await enqueueEvent(tx, {
      type: 'audit.daily_pin',
      data: {
        pin_date: pinDate,
        last_seq: last.seq.toString(),
        last_hash: last.hash,
        chain_valid: verification.valid,
      },
      recipients,
      idempotencyKey: `audit.daily_pin:${pinDate}`,
      correlationId: `job_audit_pin_${pinDate}`,
      priority: verification.valid ? 'normal' : 'urgent',
      links: { primary: appUrl(deps.config.APP_ORIGINS, '/audit') },
      occurredAt: now,
    });
    if (!verification.valid) {
      deps.logger.error('audit chain verification failed', {
        firstInvalidSeq: verification.firstInvalidSeq,
      });
    }
    return event.created;
  });
};
