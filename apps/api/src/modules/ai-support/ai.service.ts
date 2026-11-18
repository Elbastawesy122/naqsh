// AI support service (AI1, §13.2). The backend never calls a model; it decides whether a capability
// may run (the budget controller), records runs as numbers only, keeps schema-valid output as
// suggestions, and issues the short-lived assistant token. Nothing here changes business data.
//
// Budget controller order (the first failing check is the reason):
//   NOT_RELEASED (AI_CAPABILITIES_RELEASED off: I5 not cleared) → DISABLED (switch off) →
//   COST_CAP_UNSET (EX-18) → DAILY_RUN_CAP_REACHED → MONTHLY_RUN_CAP_REACHED →
//   MONTHLY_COST_CAP_REACHED.
// Caps count RESERVED runs (a run is reserved before the model is called), and the reservation
// locks the capability's settings row, so two concurrent reservations can't both take the last slot.
// Periods are calendar day / month in Riyadh (UTC+3, no daylight saving).
import { createHash, randomBytes } from 'node:crypto';

import {
  AI_MODEL_PRICES,
  AI_SUGGESTION_PAYLOADS,
  type AiCapability,
  type AiUnavailableReason,
  type FinishAiRunRequest,
  type StartAiRunRequest,
  type UpdateAiSettingRequest,
} from '@naqsh/contracts';
import type { z } from 'zod';

import { AppError, type Db, type Tx, writeAudit } from '../../core/index.js';

const RIYADH_OFFSET_MS = 3 * 3_600_000;
export const ASSISTANT_TOKEN_TTL_MS = 5 * 60_000;

/** Deployment-level controls: the release gate (I5) and the EX-18 global monthly cap. */
export interface AiGate {
  readonly released: boolean;
  readonly globalCapUsd: string;
}

/** Start of the Riyadh calendar day and month containing `now`. */
export const periodStarts = (now: Date): { dayStart: Date; monthStart: Date } => {
  const local = new Date(now.getTime() + RIYADH_OFFSET_MS);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  return {
    dayStart: new Date(Date.UTC(y, m, local.getUTCDate()) - RIYADH_OFFSET_MS),
    monthStart: new Date(Date.UTC(y, m, 1) - RIYADH_OFFSET_MS),
  };
};

/** "12.3456" → 123456n (ten-thousandths of a dollar): exact comparison, no floats. */
export const usdUnits = (value: string): bigint => {
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0').slice(0, 4));
};
const fromUnits = (units: bigint): string => {
  const whole = units / 10_000n;
  const fraction = (units % 10_000n).toString().padStart(4, '0').replace(/0+$/, '');
  return fraction === '' ? whole.toString() : `${whole.toString()}.${fraction}`;
};

export interface AvailabilityInput {
  readonly released: boolean;
  readonly enabled: boolean;
  readonly monthlyCostCapUsd: string | null;
  readonly dailyRunCap: number;
  readonly monthlyRunCap: number;
  readonly runsToday: number;
  readonly runsThisMonth: number;
  readonly costThisMonthUsd: string;
  /** EX-18 global cap and this month's spend across all capabilities (omitted = not checked). */
  readonly globalCapUsd?: string;
  readonly globalCostThisMonthUsd?: string;
}

/** The budget controller's decision (pure). Null = the capability may run one more time now. */
export const unavailableReason = (input: AvailabilityInput): AiUnavailableReason | null => {
  if (!input.released) return 'NOT_RELEASED';
  if (!input.enabled) return 'DISABLED';
  if (input.monthlyCostCapUsd === null) return 'COST_CAP_UNSET';
  if (input.runsToday >= input.dailyRunCap) return 'DAILY_RUN_CAP_REACHED';
  if (input.runsThisMonth >= input.monthlyRunCap) return 'MONTHLY_RUN_CAP_REACHED';
  if (usdUnits(input.costThisMonthUsd) >= usdUnits(input.monthlyCostCapUsd)) {
    return 'MONTHLY_COST_CAP_REACHED';
  }
  if (
    input.globalCapUsd !== undefined &&
    usdUnits(input.globalCostThisMonthUsd ?? '0') >= usdUnits(input.globalCapUsd)
  ) {
    return 'GLOBAL_COST_CAP_REACHED';
  }
  return null;
};

type SettingRow = NonNullable<Awaited<ReturnType<Db['aiSetting']['findUnique']>>>;

const usageOf = async (db: Db | Tx, capability: AiCapability, now: Date) => {
  const { dayStart, monthStart } = periodStarts(now);
  const [runsToday, runsThisMonth, cost] = await Promise.all([
    db.aiRun.count({ where: { capability, startedAt: { gte: dayStart } } }),
    db.aiRun.count({ where: { capability, startedAt: { gte: monthStart } } }),
    db.aiRun.aggregate({
      where: { capability, startedAt: { gte: monthStart } },
      _sum: { costUsd: true },
    }),
  ]);
  return {
    runsToday,
    runsThisMonth,
    costThisMonthUsd: fromUnits(usdUnits(cost._sum.costUsd?.toFixed(4) ?? '0')),
  };
};

/** Spend this Riyadh month across every capability (EX-18 global cap). */
export const globalCostThisMonth = async (db: Db | Tx, now: Date) => {
  const { monthStart } = periodStarts(now);
  const cost = await db.aiRun.aggregate({
    where: { startedAt: { gte: monthStart } },
    _sum: { costUsd: true },
  });
  return fromUnits(usdUnits(cost._sum.costUsd?.toFixed(4) ?? '0'));
};

const viewOf = async (db: Db | Tx, row: SettingRow, gate: AiGate, now: Date) => {
  const usage = await usageOf(db, row.capability, now);
  const reason = unavailableReason({
    released: gate.released,
    globalCapUsd: gate.globalCapUsd,
    globalCostThisMonthUsd: await globalCostThisMonth(db, now),
    enabled: row.enabled,
    monthlyCostCapUsd: row.monthlyCostCapUsd
      ? fromUnits(usdUnits(row.monthlyCostCapUsd.toFixed(4)))
      : null,
    dailyRunCap: row.dailyRunCap,
    monthlyRunCap: row.monthlyRunCap,
    ...usage,
  });
  return {
    capability: row.capability,
    enabled: row.enabled,
    dailyRunCap: row.dailyRunCap,
    monthlyRunCap: row.monthlyRunCap,
    monthlyCostCapUsd: row.monthlyCostCapUsd
      ? fromUnits(usdUnits(row.monthlyCostCapUsd.toFixed(4)))
      : null,
    updatedBy: row.updatedById,
    updatedAt: row.updatedAt.toISOString(),
    usage,
    available: reason === null,
    unavailableReason: reason,
  };
};
export type AiSettingView = Awaited<ReturnType<typeof viewOf>>;

const ORDER: readonly AiCapability[] = ['DOC', 'REVIEW', 'ASSIST', 'INSIGHT'];

export const listAiSettings = async (db: Db, gate: AiGate, now: Date) => {
  const rows = await db.aiSetting.findMany();
  rows.sort((a, b) => ORDER.indexOf(a.capability) - ORDER.indexOf(b.capability));
  return Promise.all(rows.map((row) => viewOf(db, row, gate, now)));
};

/** Locks the capability's row (serializes cap checks) and returns its current view. */
const lockedView = async (tx: Tx, capability: AiCapability, gate: AiGate, now: Date) => {
  await tx.$queryRaw`SELECT 1 FROM ai_settings WHERE capability = ${capability}::ai_capability FOR UPDATE`;
  const row = await tx.aiSetting.findUnique({ where: { capability } });
  if (!row) throw new AppError('NOT_FOUND');
  return { row, view: await viewOf(tx, row, gate, now) };
};

export const capabilityStatus = async (
  db: Db,
  capability: AiCapability,
  gate: AiGate,
  now: Date,
) => {
  const row = await db.aiSetting.findUnique({ where: { capability } });
  if (!row) throw new AppError('NOT_FOUND');
  const view = await viewOf(db, row, gate, now);
  return { capability, available: view.available, reason: view.unavailableReason };
};

const unavailable = (reason: AiUnavailableReason) =>
  new AppError('FORBIDDEN', 'AI capability unavailable.', [
    { path: 'capability', message: reason },
  ]);

// ------------------------------------------------------------------------------------------------
// Admin: switches and caps (step-up, reason, audited)
// ------------------------------------------------------------------------------------------------

export const updateAiSetting = async (
  tx: Tx,
  input: {
    capability: AiCapability;
    change: z.output<typeof UpdateAiSettingRequest>;
    actorUserId: string;
    gate: AiGate;
    correlationId: string;
    now: Date;
  },
) => {
  const { row: before } = await lockedView(tx, input.capability, input.gate, input.now);
  const { change } = input;
  const next = {
    enabled: change.enabled ?? before.enabled,
    dailyRunCap: change.dailyRunCap ?? before.dailyRunCap,
    monthlyRunCap: change.monthlyRunCap ?? before.monthlyRunCap,
    monthlyCostCapUsd:
      change.monthlyCostCapUsd === undefined
        ? (before.monthlyCostCapUsd?.toFixed(4) ?? null)
        : change.monthlyCostCapUsd,
  };
  if (next.enabled && !before.enabled) {
    if (!input.gate.released) {
      throw new AppError('RULE_VIOLATION', 'AI release gate not cleared.', [
        {
          path: 'enabled',
          message:
            'لا يمكن تفعيل قدرات الذكاء الاصطناعي في هذه البيئة قبل اعتماد الإطلاق (I5: مراجعة شروط المزود EX-13 والسقف المالي EX-18).',
        },
      ]);
    }
  }
  if (next.enabled && next.monthlyCostCapUsd === null) {
    throw new AppError('RULE_VIOLATION', 'Monthly cost cap required.', [
      {
        path: 'monthlyCostCapUsd',
        message: 'التفعيل يتطلب سقفًا ماليًا شهريًا يعتمده المالك (EX-18).',
      },
    ]);
  }
  const updated = await tx.aiSetting.update({
    where: { capability: input.capability },
    data: { ...next, updatedById: input.actorUserId, updatedAt: input.now },
  });
  const snapshot = (r: typeof before) => ({
    enabled: r.enabled,
    daily_run_cap: r.dailyRunCap,
    monthly_run_cap: r.monthlyRunCap,
    monthly_cost_cap_usd: r.monthlyCostCapUsd?.toFixed(4) ?? null,
  });
  await writeAudit(tx, {
    actor: { type: 'PRINCIPAL', userId: input.actorUserId },
    action: 'ai.setting_changed',
    entityType: 'ai_setting',
    entityId: null,
    changes: {
      capability: input.capability,
      before: snapshot(before),
      after: snapshot(updated),
      reason: change.reason,
    },
    correlationId: input.correlationId,
    occurredAt: input.now,
  });
  return viewOf(tx, updated, input.gate, input.now);
};

// ------------------------------------------------------------------------------------------------
// n8n: runs and suggestions (records only)
// ------------------------------------------------------------------------------------------------

/**
 * USD cost in ten-thousandths, rounded UP, from AI_MODEL_PRICES (per million tokens). Unknown models
 * can't start, so 0 only happens for a run without token counts.
 */
export const costOf = (model: string, inputTokens: number, outputTokens: number): bigint => {
  const price = AI_MODEL_PRICES[model];
  if (!price) return 0n;
  // units per MTok × tokens / 1e6, rounded up
  const numerator =
    usdUnits(price.inputPerMTok) * BigInt(inputTokens) +
    usdUnits(price.outputPerMTok) * BigInt(outputTokens);
  return (numerator + 999_999n) / 1_000_000n;
};

export const startRun = async (
  tx: Tx,
  input: z.output<typeof StartAiRunRequest>,
  gate: AiGate,
  now: Date,
  requestedById: string | null = null,
) => {
  // EX-13/EX-18: only an approved, priced model can run, so every run's cost is computable.
  if (!Object.hasOwn(AI_MODEL_PRICES, input.model)) {
    throw new AppError('RULE_VIOLATION', 'Model not approved.', [
      { path: 'model', message: 'model_not_approved' },
    ]);
  }
  const { view } = await lockedView(tx, input.capability, gate, now);
  if (view.unavailableReason !== null) throw unavailable(view.unavailableReason);
  const run = await tx.aiRun.create({
    data: {
      capability: input.capability,
      workflow: input.workflow,
      promptVersion: input.prompt_version,
      model: input.model,
      correlationId: input.correlation_id ?? null,
      requestedById,
      startedAt: now,
    },
    select: { id: true },
  });
  return { run_id: run.id };
};

export const finishRun = async (
  db: Db,
  runId: string,
  input: z.output<typeof FinishAiRunRequest>,
  now: Date,
) => {
  const run = await db.aiRun.findUnique({ where: { id: runId }, select: { model: true } });
  if (!run) throw new AppError('NOT_FOUND');
  // The backend prices the run from the token counts; a higher reported cost is kept.
  const computed = costOf(run.model, input.input_tokens ?? 0, input.output_tokens ?? 0);
  const reported = input.cost_usd === undefined ? 0n : usdUnits(input.cost_usd);
  const cost = fromUnits(computed > reported ? computed : reported);
  const updated = await db.aiRun.updateMany({
    where: { id: runId, status: 'STARTED' },
    data: {
      status: input.status,
      durationMs: input.duration_ms,
      inputTokens: input.input_tokens ?? null,
      outputTokens: input.output_tokens ?? null,
      costUsd: cost,
      errorCode: input.error_code ?? null,
      finishedAt: now,
    },
  });
  if (updated.count === 1) return;
  const exists = await db.aiRun.findUnique({ where: { id: runId }, select: { id: true } });
  throw new AppError(exists ? 'STATE_CONFLICT' : 'NOT_FOUND');
};

/**
 * Stores model output as a suggestion only if it matches the capability's schema. Invalid output
 * is NOT stored: the run is marked OUTPUT_REJECTED (no output kept) and the call answers 422.
 */
export const recordSuggestion = async (
  db: Db,
  input: { runId: string; subjectType: string; subjectId: string; payload: unknown },
  gate: AiGate,
  now: Date,
) => {
  const run = await db.aiRun.findUnique({
    where: { id: input.runId },
    select: { id: true, capability: true, status: true, promptVersion: true },
  });
  if (!run) throw new AppError('NOT_FOUND');
  if (run.status !== 'STARTED' && run.status !== 'SUCCEEDED') throw new AppError('STATE_CONFLICT');
  const setting = await db.aiSetting.findUnique({ where: { capability: run.capability } });
  if (!gate.released) throw unavailable('NOT_RELEASED');
  if (!setting?.enabled) throw unavailable('DISABLED');

  const schema = AI_SUGGESTION_PAYLOADS[run.capability];
  const parsed = schema?.safeParse(input.payload);
  if (!parsed?.success) {
    await db.aiRun.updateMany({
      where: { id: run.id, status: { in: ['STARTED', 'SUCCEEDED'] } },
      data: { status: 'OUTPUT_REJECTED', finishedAt: now },
    });
    // Field paths only, never the offending values (they may contain document text).
    const issues = (parsed?.error.issues ?? []).slice(0, 10).map((issue) => ({
      path: ['payload', ...issue.path.map(String)].join('.'),
      message: issue.code,
    }));
    throw new AppError(
      'VALIDATION_FAILED',
      schema ? 'AI output does not match the schema.' : 'No output schema for this capability.',
      issues.length ? issues : [{ path: 'payload', message: 'no_schema' }],
    );
  }
  const suggestion = await db.aiSuggestion.create({
    data: {
      runId: run.id,
      capability: run.capability,
      promptVersion: run.promptVersion,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      payload: parsed.data as object,
      createdAt: now,
    },
    select: { id: true, status: true },
  });
  return { suggestion_id: suggestion.id, status: suggestion.status };
};

// ------------------------------------------------------------------------------------------------
// Assistant token (AG3 uses it; AI1 issues and verifies it)
// ------------------------------------------------------------------------------------------------

const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/** A 5-minute, read-only token bound to the asking user; refused while ASSIST is unavailable. */
export const issueAssistantToken = async (tx: Tx, userId: string, gate: AiGate, now: Date) => {
  const { view } = await lockedView(tx, 'ASSIST', gate, now);
  if (view.unavailableReason !== null) throw unavailable(view.unavailableReason);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + ASSISTANT_TOKEN_TTL_MS);
  await tx.oneTimeToken.create({
    data: {
      userId,
      purpose: 'ASSISTANT',
      tokenHash: hashToken(token),
      expiresAt,
      scope: { read_only: true },
      createdAt: now,
    },
  });
  return { token, expiresAt: expiresAt.toISOString() };
};

/** The user a valid assistant token speaks for, or null (unknown, expired, or user not active). */
export const verifyAssistantToken = async (db: Db, token: string, now: Date) => {
  const row = await db.oneTimeToken.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { userId: true, purpose: true, expiresAt: true, user: { select: { status: true } } },
  });
  if (row?.purpose !== 'ASSISTANT' || row.expiresAt <= now || row.user.status !== 'ACTIVE') {
    return null;
  }
  return { userId: row.userId, readOnly: true as const };
};
