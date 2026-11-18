// AG1–AG4 capabilities (§13.3) on the AI1 foundation. Provider and cap approved 2026-11-18:
// Anthropic `claude-haiku-5-5` (EX-13), USD 5/month global cap (EX-18).
//
// The backend never calls the model: n8n does (WF-05..08). This file gives n8n read-only work lists
// and the minimum context, decides who may see a suggestion, records a person's decision on one
// (which applies nothing), notifies the people concerned, and relays the assistant (WF-07) for the
// asking user with context built from what that user may read. No document text, prompt, question
// or answer is stored (ND-16); runs keep numbers only.
//
//   AG-DOC     quotation (QUOTATION attachment only) → extracted fields   → requester + approvers
//   AG-REVIEW  submitted request (active cycle)      → neutral notes       → approvers (not the requester)
//   AG-ASSIST  question about one's own requests     → answer, not stored  → the asker
//   AG-INSIGHT closed monthly report                 → Arabic narrative    → Finance, Senior Management
import { createHmac } from 'node:crypto';

import {
  AI_READABLE_ATTACHMENT_CATEGORIES,
  type AiCapability,
  AssistantWebhookReply,
  type Role,
  WEBHOOK_SIGNATURE,
  WEBHOOK_TOKEN_HEADER,
} from '@naqsh/contracts';

import {
  AppError,
  type AuthSession,
  type Config,
  type Db,
  type Logger,
  notifyUsers,
  type ObjectStorage,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import { canViewAttachments } from '../attachments/index.js';
import { periodReport } from '../notifications/index.js';
import { readableWhere } from '../requests/index.js';
import { type AiGate, capabilityStatus, finishRun, startRun } from './ai.service.js';

export const AI_MODEL = 'claude-haiku-5-5';
const MODEL_MEDIA = new Set(['application/pdf', 'image/png', 'image/jpeg']);
/** A subject is not retried within this window after a run on it (failed or not). */
const RETRY_AFTER_MS = 6 * 3_600_000;
const BATCH = 3;

const available = async (db: Db, capability: AiCapability, gate: AiGate, now: Date) =>
  (await capabilityStatus(db, capability, gate, now)).available;

/** Subjects with a run in the retry window (runs carry the subject in correlation_id). */
const recentlyRun = async (db: Db, capability: AiCapability, now: Date) =>
  new Set(
    (
      await db.aiRun.findMany({
        where: { capability, startedAt: { gte: new Date(now.getTime() - RETRY_AFTER_MS) } },
        select: { correlationId: true },
      })
    ).flatMap((r) => (r.correlationId ? [r.correlationId] : [])),
  );

// ------------------------------------------------------------------------------------------------
// Work lists for n8n (read-only, empty while the capability is unavailable)
// ------------------------------------------------------------------------------------------------

export const docWork = async (db: Db, gate: AiGate, now: Date) => {
  if (!(await available(db, 'DOC', gate, now))) return { items: [] };
  const recent = await recentlyRun(db, 'DOC', now);
  const done = new Set(
    (
      await db.aiSuggestion.findMany({
        where: { capability: 'DOC', subjectType: 'attachment' },
        select: { subjectId: true },
      })
    ).map((s) => s.subjectId),
  );
  const candidates = await db.attachment.findMany({
    where: {
      category: { in: [...AI_READABLE_ATTACHMENT_CATEGORIES] },
      status: 'ACTIVE',
      validationStatus: 'ACCEPTED',
      requestId: { not: null },
      detectedMime: { in: [...MODEL_MEDIA] },
      createdAt: { gte: new Date(now.getTime() - 30 * 86_400_000) },
    },
    select: { id: true, detectedMime: true, request: { select: { requestNo: true } } },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });
  const items = candidates
    .filter((a) => !done.has(a.id) && !recent.has(a.id) && a.request)
    .slice(0, BATCH)
    .map((a) => ({
      attachment_id: a.id,
      request_no: a.request?.requestNo ?? '',
      media_type: a.detectedMime as 'application/pdf' | 'image/png' | 'image/jpeg',
    }));
  return { items };
};

/** The file of a QUOTATION attachment, base64, for extraction. Other categories never leave. */
export const attachmentContent = async (
  db: Db,
  storage: ObjectStorage,
  gate: AiGate,
  attachmentId: string,
  now: Date,
) => {
  if (!(await available(db, 'DOC', gate, now))) throw new AppError('FORBIDDEN');
  const row = await db.attachment.findUnique({ where: { id: attachmentId } });
  if (
    !row ||
    !(AI_READABLE_ATTACHMENT_CATEGORIES as readonly string[]).includes(row.category) ||
    row.status !== 'ACTIVE' ||
    row.validationStatus !== 'ACCEPTED' ||
    !MODEL_MEDIA.has(row.detectedMime)
  ) {
    throw new AppError('NOT_FOUND');
  }
  const object = await storage.get(row.storageKey);
  return {
    attachment_id: row.id,
    media_type: row.detectedMime as 'application/pdf' | 'image/png' | 'image/jpeg',
    data_base64: Buffer.from(object.body).toString('base64'),
  };
};

export const reviewWork = async (db: Db, gate: AiGate, now: Date) => {
  if (!(await available(db, 'REVIEW', gate, now))) return { items: [] };
  const recent = await recentlyRun(db, 'REVIEW', now);
  const cycles = await db.approvalCycle.findMany({
    where: { status: 'ACTIVE' },
    select: {
      id: true,
      startedAt: true,
      requestSnapshot: true,
      amountSnapshot: true,
      request: { select: { id: true, requestNo: true } },
    },
    orderBy: { startedAt: 'asc' },
    take: 50,
  });
  const items = [];
  for (const cycle of cycles) {
    if (recent.has(cycle.id)) continue;
    const reviewed = await db.aiSuggestion.count({
      where: {
        capability: 'REVIEW',
        subjectType: 'purchase_request',
        subjectId: cycle.request.requestNo,
        createdAt: { gte: cycle.startedAt },
      },
    });
    if (reviewed > 0) continue;
    const snapshot = (cycle.requestSnapshot ?? {}) as Record<string, unknown>;
    const attachmentIds = ((snapshot['attachments'] ?? []) as { id: string }[]).map((a) => a.id);
    const extractions = await db.aiSuggestion.findMany({
      where: { capability: 'DOC', subjectType: 'attachment', subjectId: { in: attachmentIds } },
      select: { payload: true },
    });
    const flags = await db.reviewFlag.findMany({
      where: { requestId: cycle.request.id },
      select: { type: true, score: true, status: true },
    });
    // Business data needed to compare items, prices and quotations; no personal data.
    items.push({
      request_no: cycle.request.requestNo,
      cycle_id: cycle.id,
      context: {
        title: snapshot['title'],
        purpose: snapshot['purpose'],
        total_amount_sar: cycle.amountSnapshot.toFixed(2),
        supplier: (snapshot['supplier'] as { name?: string } | undefined)?.name ?? null,
        items: snapshot['items'],
        budget_exceeded: snapshot['budgetExceeded'],
        budget_reason: snapshot['budgetReason'],
        quote_exception: snapshot['quoteException'],
        quote_exception_reason: snapshot['quoteExceptionReason'],
        quotation_extractions: extractions.map((e) => e.payload),
        review_flags: flags,
      },
    });
    if (items.length >= BATCH) break;
  }
  return { items };
};

export const insightWork = async (deps: { db: Db; logger: Logger }, gate: AiGate, now: Date) => {
  if (!(await available(deps.db, 'INSIGHT', gate, now))) return { items: [] };
  const local = new Date(now.getTime() + 3 * 3_600_000);
  const prev = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1));
  const label = `monthly-${String(prev.getUTCFullYear())}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
  const done = await deps.db.aiSuggestion.count({
    where: { capability: 'INSIGHT', subjectType: 'report', subjectId: label },
  });
  if (done > 0 || (await recentlyRun(deps.db, 'INSIGHT', now)).has(label)) return { items: [] };
  try {
    const report = await periodReport(deps, label, now);
    return { items: [{ period: label, context: report as unknown as Record<string, unknown> }] };
  } catch {
    return { items: [] };
  }
};

// ------------------------------------------------------------------------------------------------
// Who sees a suggestion, and notifications
// ------------------------------------------------------------------------------------------------

const REVIEW_READERS: readonly Role[] = [
  'PROJECT_MANAGER',
  'FINANCE_MANAGER',
  'CEO',
  'DEPUTY_CEO',
  'SENIOR_MANAGEMENT',
  'AUDITOR',
];
const REPORT_READERS: readonly Role[] = ['FINANCE_MANAGER', 'SENIOR_MANAGEMENT', 'CEO', 'AUDITOR'];

type SuggestionRow = NonNullable<Awaited<ReturnType<Db['aiSuggestion']['findUnique']>>>;
const toDto = (s: SuggestionRow) => ({
  id: s.id,
  capability: s.capability,
  subjectType: s.subjectType,
  subjectId: s.subjectId,
  promptVersion: s.promptVersion,
  payload: s.payload,
  status: s.status,
  decidedBy: s.decidedById,
  decidedAt: s.decidedAt?.toISOString() ?? null,
  createdAt: s.createdAt.toISOString(),
});

/** Visible suggestions for a subject. A request covers its review notes and its quotations' extractions. */
export const listSuggestions = async (
  db: Db,
  actor: AuthSession,
  subjectType: 'attachment' | 'purchase_request' | 'report',
  subjectId: string,
) => {
  if (subjectType === 'report') {
    if (!actor.roles.some((r) => REPORT_READERS.includes(r))) throw new AppError('FORBIDDEN');
    const rows = await db.aiSuggestion.findMany({
      where: { capability: 'INSIGHT', subjectType: 'report', subjectId },
      orderBy: { createdAt: 'desc' },
    });
    return { items: rows.map(toDto) };
  }
  const request = await db.purchaseRequest.findFirst({
    where: {
      AND: [
        subjectType === 'purchase_request'
          ? { requestNo: subjectId }
          : { attachments: { some: { id: subjectId } } },
        await readableWhere(db, actor),
      ],
    },
    select: { id: true, requestNo: true, requesterId: true, projectId: true, status: true },
  });
  if (!request) throw new AppError('NOT_FOUND');
  const items: SuggestionRow[] = [];
  if (await canViewAttachments(db, actor, request)) {
    const ids = (
      await db.attachment.findMany({
        where: {
          requestId: request.id,
          ...(subjectType === 'attachment' ? { id: subjectId } : {}),
        },
        select: { id: true },
      })
    ).map((a) => a.id);
    items.push(
      ...(await db.aiSuggestion.findMany({
        where: { capability: 'DOC', subjectType: 'attachment', subjectId: { in: ids } },
        orderBy: { createdAt: 'desc' },
      })),
    );
  }
  const reviewer =
    request.requesterId !== actor.userId && actor.roles.some((r) => REVIEW_READERS.includes(r));
  if (subjectType === 'purchase_request' && reviewer) {
    items.push(
      ...(await db.aiSuggestion.findMany({
        where: {
          capability: 'REVIEW',
          subjectType: 'purchase_request',
          subjectId: request.requestNo,
        },
        orderBy: { createdAt: 'desc' },
      })),
    );
  }
  return { items: items.map(toDto) };
};

export const decideSuggestion = async (
  db: Db,
  actor: AuthSession,
  suggestionId: string,
  decision: 'ACCEPTED' | 'DISMISSED',
  correlationId: string,
  now: Date,
) => {
  const row = await db.aiSuggestion.findUnique({ where: { id: suggestionId } });
  if (!row) throw new AppError('NOT_FOUND');
  // Visible to the actor? (reuses the listing rules)
  const subjectType = row.subjectType as 'attachment' | 'purchase_request' | 'report';
  const visible = await listSuggestions(db, actor, subjectType, row.subjectId).catch(() => ({
    items: [],
  }));
  if (!visible.items.some((s) => s.id === row.id)) throw new AppError('NOT_FOUND');
  // The Auditor reads; it doesn't decide (scenario 18).
  if (actor.roles.every((r) => r === 'AUDITOR')) throw new AppError('FORBIDDEN');
  return withTransaction(db, async (tx) => {
    const updated = await tx.aiSuggestion.updateMany({
      where: { id: row.id, status: 'PENDING_REVIEW' },
      data: { status: decision, decidedById: actor.userId, decidedAt: now },
    });
    if (updated.count !== 1) throw new AppError('STATE_CONFLICT');
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'ai.suggestion_decided',
      entityType: 'ai_suggestion',
      entityId: row.id,
      changes: {
        capability: row.capability,
        decision,
        subject: `${row.subjectType}:${row.subjectId}`,
      },
      correlationId,
      occurredAt: now,
    });
    return toDto(await tx.aiSuggestion.findUniqueOrThrow({ where: { id: row.id } }));
  });
};

const usersWith = async (db: Db, roles: readonly Role[]) =>
  (
    await db.user.findMany({
      where: { status: 'ACTIVE', roles: { some: { role: { in: [...roles] } } } },
      select: { id: true },
    })
  ).map((u) => u.id);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * In-app notice that a suggestion is ready (§12.1: written by the backend, not n8n). Best effort:
 * the suggestion is already stored, so a notification problem is logged and never fails the call.
 */
export const notifySuggestion = async (db: Db, logger: Logger, suggestionId: string, now: Date) => {
  try {
    await notifyOrThrow(db, suggestionId, now);
  } catch (error) {
    logger.warn('AI suggestion notification failed', {
      suggestionId,
      reason: error instanceof Error ? error.name : 'error',
    });
  }
};

const notifyOrThrow = async (db: Db, suggestionId: string, now: Date) => {
  const s = await db.aiSuggestion.findUnique({ where: { id: suggestionId } });
  if (!s) return;
  await withTransaction(db, async (tx) => {
    if (s.capability === 'DOC') {
      if (!UUID.test(s.subjectId)) return;
      const a = await tx.attachment.findUnique({
        where: { id: s.subjectId },
        select: { request: { select: { requestNo: true, requesterId: true } } },
      });
      if (!a?.request) return;
      await notifyUsers(tx, [a.request.requesterId], {
        type: 'ai.suggestion.ready',
        title: `اقتراح آلي: بيانات عرض السعر للطلب ${a.request.requestNo} جاهزة للمراجعة`,
        link: `/requests/${a.request.requestNo}`,
        now,
      });
    } else if (s.capability === 'REVIEW') {
      const r = await tx.purchaseRequest.findUnique({
        where: { requestNo: s.subjectId },
        select: { requestNo: true, project: { select: { primaryPmId: true } } },
      });
      if (!r) return;
      const ids = [
        ...(r.project.primaryPmId ? [r.project.primaryPmId] : []),
        ...(await usersWith(db, ['FINANCE_MANAGER'])),
      ];
      await notifyUsers(tx, ids, {
        type: 'ai.suggestion.ready',
        title: `ملاحظات مراجعة آلية للطلب ${r.requestNo} (اقتراح فقط، لا يغيّر القرار)`,
        link: `/requests/${r.requestNo}`,
        now,
      });
    } else if (s.capability === 'INSIGHT') {
      await notifyUsers(tx, await usersWith(db, ['SENIOR_MANAGEMENT', 'FINANCE_MANAGER']), {
        type: 'ai.suggestion.ready',
        title: `ملخص آلي لتقرير ${s.subjectId} جاهز`,
        link: '/reports',
        now,
      });
    }
  });
};

// ------------------------------------------------------------------------------------------------
// Assistant (AG-ASSIST via WF-07): synchronous, read-only, nothing stored but the run's numbers
// ------------------------------------------------------------------------------------------------

export const askAssistant = async (
  deps: { db: Db; logger: Logger; config: Config },
  gate: AiGate,
  actor: AuthSession,
  question: string,
  now: Date,
) => {
  const { db, config } = deps;
  const url = config.N8N_ASSISTANT_WEBHOOK_URL;
  if (!url || !config.N8N_WEBHOOK_SECRET || !config.N8N_WEBHOOK_TOKEN) {
    throw new AppError('UNAVAILABLE', 'The assistant is not configured.');
  }
  const run = await withTransaction(db, (tx) =>
    startRun(
      tx,
      { capability: 'ASSIST', workflow: 'wf-07', prompt_version: 'assist-1', model: AI_MODEL },
      gate,
      now,
      actor.userId,
    ),
  );
  // Context = only what this user may read (§13.3 "بصلاحيات السائل"): their readable requests.
  const requests = await db.purchaseRequest.findMany({
    where: await readableWhere(db, actor),
    select: {
      requestNo: true,
      title: true,
      status: true,
      totalAmount: true,
      updatedAt: true,
      requesterId: true,
      cycles: {
        orderBy: { cycleNo: 'desc' },
        take: 1,
        select: {
          cycleNo: true,
          status: true,
          steps: {
            orderBy: { stepOrder: 'asc' },
            select: { requiredAuthority: true, status: true, comment: true, decision: true },
          },
        },
      },
    },
    orderBy: { updatedAt: 'desc' },
    take: 15,
  });
  const context = {
    today: now.toISOString().slice(0, 10),
    requests: requests.map((r) => ({
      request_no: r.requestNo,
      title: r.title,
      mine: r.requesterId === actor.userId,
      status: r.status,
      total_sar: r.totalAmount.toFixed(2),
      updated: r.updatedAt.toISOString().slice(0, 10),
      cycle: r.cycles[0]
        ? {
            no: r.cycles[0].cycleNo,
            status: r.cycles[0].status,
            steps: r.cycles[0].steps.map((s) => ({
              authority: s.requiredAuthority,
              status: s.status,
              rejection_reason: s.decision === 'REJECTED' ? s.comment : null,
            })),
          }
        : null,
    })),
    approval_matrix:
      'PM < 10,000 SAR; PM+Finance 10,000–49,999.99; PM+Finance+CEO ≥ 50,000; budget overrun adds Finance and CEO',
  };
  const body = JSON.stringify({ run_id: run.run_id, question, context });
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [WEBHOOK_SIGNATURE.timestampHeader]: timestamp,
        [WEBHOOK_SIGNATURE.signatureHeader]: `sha256=${createHmac(
          'sha256',
          config.N8N_WEBHOOK_SECRET,
        )
          .update(WEBHOOK_SIGNATURE.signedPayload(timestamp, body), 'utf8')
          .digest('hex')}`,
        [WEBHOOK_TOKEN_HEADER]: config.N8N_WEBHOOK_TOKEN,
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status < 200 || response.status >= 300)
      throw new Error(`HTTP ${String(response.status)}`);
    const reply = AssistantWebhookReply.parse(await response.json());
    await finishRun(
      db,
      run.run_id,
      {
        status: 'SUCCEEDED',
        duration_ms: Date.now() - started,
        input_tokens: reply.input_tokens,
        output_tokens: reply.output_tokens,
      },
      new Date(),
    );
    return { answer: reply.answer, runId: run.run_id };
  } catch (error) {
    deps.logger.warn('assistant run failed', {
      runId: run.run_id,
      reason: error instanceof Error ? error.name : 'error',
    });
    await finishRun(
      db,
      run.run_id,
      { status: 'FAILED', duration_ms: Date.now() - started, error_code: 'assistant_unavailable' },
      new Date(),
    ).catch(() => undefined);
    throw new AppError('UNAVAILABLE', 'The assistant is unavailable right now.');
  }
};
