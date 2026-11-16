// app_settings access (F2, §16.3, §11.1). Reads fall back to the reviewed default when no row
// exists. Every change is validated against the key's schema and audited in the same
// transaction (§15.2 "every change in Audit"). The route requires settings.manage + step-up.
import { writeAudit } from '../audit/writer.js';
import type { Db, Prisma, Tx } from '../db/client.js';
import { AppError, issuesOf } from '../errors.js';
import type { Logger } from '../logger.js';
import {
  isSettingKey,
  SETTING_KEYS,
  SETTINGS,
  type SettingKey,
  type SettingValue,
} from './definitions.js';

export interface SettingView {
  readonly key: SettingKey;
  readonly value: unknown;
  readonly defaultValue: unknown;
  readonly isDefault: boolean;
  readonly description: string;
  readonly updatedBy: string | null;
  readonly updatedAt: string | null;
}

type Reader = Pick<Db, 'appSetting'> | Pick<Tx, 'appSetting'>;

/**
 * The effective value of one setting. A stored value that no longer matches its schema (e.g. after
 * a definition change) is ignored in favour of the default and reported.
 */
export const getSetting = async <K extends SettingKey>(
  db: Reader,
  key: K,
  logger?: Logger,
): Promise<SettingValue<K>> => {
  const definition = SETTINGS[key];
  const row = await db.appSetting.findUnique({ where: { key } });
  if (!row) return definition.default as SettingValue<K>;
  const parsed = definition.schema.safeParse(row.value);
  if (parsed.success) return parsed.data as SettingValue<K>;
  logger?.error('stored setting is invalid; using the default', { key });
  return definition.default as SettingValue<K>;
};

/** Several settings in one query. */
export const getSettings = async <K extends SettingKey>(
  db: Reader,
  keys: readonly K[],
  logger?: Logger,
): Promise<{ [P in K]: SettingValue<P> }> => {
  const rows = await db.appSetting.findMany({ where: { key: { in: [...keys] } } });
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const definition = SETTINGS[key];
    const parsed = stored.has(key) ? definition.schema.safeParse(stored.get(key)) : undefined;
    if (parsed && !parsed.success)
      logger?.error('stored setting is invalid; using the default', { key });
    result[key] = parsed?.success ? parsed.data : definition.default;
  }
  return result as { [P in K]: SettingValue<P> };
};

export const listSettings = async (db: Db): Promise<SettingView[]> => {
  const rows = await db.appSetting.findMany();
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return SETTING_KEYS.map((key) => {
    const definition = SETTINGS[key];
    const row = byKey.get(key);
    const parsed = row ? definition.schema.safeParse(row.value) : undefined;
    return {
      key,
      value: parsed?.success ? parsed.data : definition.default,
      defaultValue: definition.default,
      isDefault: !parsed?.success,
      description: definition.description,
      updatedBy: row?.updatedById ?? null,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  });
};

export interface UpdateSettingInput {
  readonly key: string;
  readonly value: unknown;
  readonly reason: string;
  readonly actorUserId: string;
  readonly correlationId: string;
  readonly now: Date;
}

/** Validates and stores a new value, and audits the change, all in `tx`. */
export const updateSetting = async (tx: Tx, input: UpdateSettingInput): Promise<SettingView> => {
  if (!isSettingKey(input.key)) throw new AppError('NOT_FOUND', 'Unknown setting.');
  const key = input.key;
  const definition = SETTINGS[key];
  const parsed = definition.schema.safeParse(input.value);
  if (!parsed.success) {
    throw new AppError(
      'VALIDATION_FAILED',
      undefined,
      issuesOf(parsed.error).map((issue) => ({
        path: issue.path ? `value.${issue.path}` : 'value',
        message: issue.message,
      })),
    );
  }

  // Lock the row (if any) so concurrent changes are audited with the right "from" value.
  const existing = await tx.$queryRaw<{ value: unknown }[]>`
    SELECT value FROM app_settings WHERE key = ${key} FOR UPDATE`;
  const previous = existing[0] ? definition.schema.safeParse(existing[0].value) : undefined;
  const from: unknown = previous?.success ? previous.data : definition.default;

  const value = parsed.data as Prisma.InputJsonValue;
  const row = await tx.appSetting.upsert({
    where: { key },
    create: { key, value, updatedById: input.actorUserId, updatedAt: input.now },
    update: { value, updatedById: input.actorUserId, updatedAt: input.now },
  });

  await writeAudit(tx, {
    actor: { type: 'PRINCIPAL', userId: input.actorUserId },
    action: 'settings.updated',
    entityType: 'app_setting',
    entityId: key,
    changes: { key, from, to: parsed.data, reason: input.reason },
    correlationId: input.correlationId,
    occurredAt: input.now,
  });

  return {
    key,
    value: parsed.data,
    defaultValue: definition.default,
    isDefault: false,
    description: definition.description,
    updatedBy: row.updatedById,
    updatedAt: row.updatedAt.toISOString(),
  };
};
