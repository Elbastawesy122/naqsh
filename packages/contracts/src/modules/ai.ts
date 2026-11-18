// AI support contracts (AI1, §13.1–13.2, ND-16, ND-18, CFG-14).
//
// The backend never calls a model. n8n runs the AI Agent node; the backend decides whether a
// capability may run (switch + release gate + caps), records each run WITHOUT any document or
// prompt text, and stores model output only as a validated suggestion that a person decides on.
// Session API bodies are camelCase; the n8n integration API is snake_case (§12.5).
import { z } from 'zod';

import { IsoDateTime, Reason, Uuid } from '../common.js';
import type { AttachmentCategory } from '../enums.js';
import { AiCapability, AiRunStatus, AiSuggestionStatus } from '../enums.js';

/** USD amount with up to 4 decimals ("0.0123"). Model usage is billed in USD; EX-18 sets the cap. */
export const UsdAmount = z.string().regex(/^(0|[1-9]\d{0,7})(\.\d{1,4})?$/, 'USD amount');

/**
 * Why a capability can't run right now (the budget controller's answer). `NOT_RELEASED`: the AI
 * release gate (I5: EX-13 provider terms, EX-18 cost cap) is not cleared in this deployment.
 */
export const AiUnavailableReason = z.enum([
  'DISABLED',
  'NOT_RELEASED',
  'COST_CAP_UNSET',
  'DAILY_RUN_CAP_REACHED',
  'MONTHLY_RUN_CAP_REACHED',
  'MONTHLY_COST_CAP_REACHED',
  /** EX-18: the global monthly cap across all capabilities (AI_GLOBAL_MONTHLY_CAP_USD). */
  'GLOBAL_COST_CAP_REACHED',
]);
export type AiUnavailableReason = z.infer<typeof AiUnavailableReason>;

/**
 * Attachment categories an AI read endpoint may ever return (§13.3 "فئات مسموحة فقط"). The
 * capability endpoints (AG1+) must refuse every other category; delegation documents and legacy
 * evidence are never sent to a model.
 */
export const AI_READABLE_ATTACHMENT_CATEGORIES = ['QUOTATION'] as const satisfies readonly z.infer<
  typeof AttachmentCategory
>[];

// ------------------------------------------------------------------------------------------------
// Admin (session API, permission ai.manage_capabilities)
// ------------------------------------------------------------------------------------------------

export const AiSettingDto = z.strictObject({
  capability: AiCapability,
  enabled: z.boolean(),
  dailyRunCap: z.number().int().min(0),
  monthlyRunCap: z.number().int().min(0),
  /** Null until the owner sets it (EX-18); a capability can't be enabled without it. */
  monthlyCostCapUsd: UsdAmount.nullable(),
  updatedBy: Uuid.nullable(),
  updatedAt: IsoDateTime,
  usage: z.strictObject({
    runsToday: z.number().int().min(0),
    runsThisMonth: z.number().int().min(0),
    costThisMonthUsd: UsdAmount,
  }),
  available: z.boolean(),
  unavailableReason: AiUnavailableReason.nullable(),
});
export const AiSettingsResponse = z.strictObject({
  items: z.array(AiSettingDto),
  /** EX-18 global cap (deployment setting) and this month's spend across capabilities. */
  global: z.strictObject({
    monthlyCapUsd: UsdAmount,
    costThisMonthUsd: UsdAmount,
    reached: z.boolean(),
  }),
  /** Whether this deployment has the AI release gate cleared (I5). */
  released: z.boolean(),
});

/** PATCH /api/ai/settings/{capability}: step-up, reason, audited. At least one change. */
export const UpdateAiSettingRequest = z
  .strictObject({
    enabled: z.boolean().optional(),
    dailyRunCap: z.number().int().min(0).max(100_000).optional(),
    monthlyRunCap: z.number().int().min(0).max(1_000_000).optional(),
    monthlyCostCapUsd: UsdAmount.nullable().optional(),
    reason: Reason,
  })
  .refine(
    (v) =>
      v.enabled !== undefined ||
      v.dailyRunCap !== undefined ||
      v.monthlyRunCap !== undefined ||
      v.monthlyCostCapUsd !== undefined,
    { message: 'Nothing to change', path: ['enabled'] },
  );

/** POST /api/ai/assistant/token: 5-minute, read-only token bound to the asking user (§13.2). */
export const AssistantTokenResponse = z.strictObject({
  token: z.string().min(32),
  expiresAt: IsoDateTime,
});

// ------------------------------------------------------------------------------------------------
// n8n integration API (/integrations/v1/ai/*). Records only; never changes business data.
// ------------------------------------------------------------------------------------------------

/** Version label the workflow sends with every result (§13, "نقل prompt_version"). */
const PromptVersion = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/);
const Label = z.string().trim().min(1).max(100);

/** GET /integrations/v1/ai/capabilities/{capability} (scope ai:runs). */
export const AiCapabilityStatusResponse = z.strictObject({
  capability: AiCapability,
  available: z.boolean(),
  reason: AiUnavailableReason.nullable(),
});

/**
 * POST /integrations/v1/ai/runs (scope ai:runs): reserve a run BEFORE calling the model. Refused
 * (403) when the capability is unavailable, so a disabled or capped capability never runs.
 */
export const StartAiRunRequest = z.strictObject({
  capability: AiCapability,
  workflow: Label,
  prompt_version: PromptVersion,
  model: Label,
  correlation_id: z.string().max(100).optional(),
});
export const StartAiRunResponse = z.strictObject({ run_id: Uuid });

/** POST /integrations/v1/ai/runs/{runId}/result (scope ai:runs): numbers only, never text. */
export const FinishAiRunRequest = z.strictObject({
  status: AiRunStatus.extract(['SUCCEEDED', 'FAILED']),
  duration_ms: z.number().int().min(0).max(3_600_000),
  input_tokens: z.number().int().min(0).optional(),
  output_tokens: z.number().int().min(0).optional(),
  cost_usd: UsdAmount.optional(),
  /** Short machine code for a failure (e.g. "timeout"); never model output. */
  error_code: z
    .string()
    .regex(/^[a-z0-9_.-]{1,50}$/)
    .optional(),
});

/**
 * Document extraction (AG-DOC, §13.3): what a quotation says, with a confidence per field and the
 * missing fields. The reference schema for AI1; capabilities without a schema store nothing.
 */
const Confidence = z.number().min(0).max(1);
const Extracted = <T extends z.ZodType>(value: T) =>
  z.strictObject({ value: value.nullable(), confidence: Confidence });
export const DocExtractionPayload = z.strictObject({
  supplier_name: Extracted(z.string().max(300)),
  vat_number: Extracted(z.string().regex(/^\d{15}$/)),
  quote_number: Extracted(z.string().max(100)),
  quote_date: Extracted(z.iso.date()),
  valid_until: Extracted(z.iso.date()),
  total_amount: Extracted(z.string().regex(/^\d{1,12}(\.\d{1,2})?$/)),
  vat_amount: Extracted(z.string().regex(/^\d{1,12}(\.\d{1,2})?$/)),
  items: z
    .array(
      z.strictObject({
        description: z.string().max(500),
        quantity: z
          .string()
          .regex(/^\d{1,9}(\.\d{1,3})?$/)
          .nullable(),
        unit_price: z
          .string()
          .regex(/^\d{1,12}(\.\d{1,2})?$/)
          .nullable(),
        confidence: Confidence,
      }),
    )
    .max(200),
  missing_fields: z.array(z.string().max(50)).max(20),
});

/** POST /integrations/v1/ai/suggestions (scope ai:suggestions). */
export const RecordAiSuggestionRequest = z.strictObject({
  run_id: Uuid,
  subject_type: z.enum(['attachment', 'purchase_request', 'report', 'workflow_failure']),
  subject_id: z.string().min(1).max(100),
  /** Validated against AI_SUGGESTION_PAYLOADS[capability of the run]; invalid output is not stored. */
  payload: z.unknown(),
});
export const RecordAiSuggestionResponse = z.strictObject({
  suggestion_id: Uuid,
  status: AiSuggestionStatus,
});

// ------------------------------------------------------------------------------------------------
// AG1–AG4 (EX-13 approved 2026-11-18: Anthropic, model claude-haiku-5-5; EX-18: $5/month global cap)
// ------------------------------------------------------------------------------------------------

/**
 * Models a run may name, with their USD prices per million tokens (input, output) for prompts up to
 * 100K tokens. The backend computes each run's cost from the reported token counts, so the cap
 * never depends on a number the workflow sends. A model not listed here can't run.
 */
export const AI_MODEL_PRICES: Readonly<
  Record<string, { inputPerMTok: string; outputPerMTok: string }>
> = {
  'claude-haiku-5-5': { inputPerMTok: '0.10', outputPerMTok: '0.50' },
};

/** AG-REVIEW (WF-06): neutral notes for the approvers; never a recommendation to approve/reject. */
export const ReviewNotesPayload = z.strictObject({
  summary: z.string().max(1000),
  notes: z
    .array(
      z.strictObject({
        kind: z.enum(['ITEM_DESCRIPTION', 'PRICE', 'QUOTATION', 'BUDGET', 'SUPPLIER', 'OTHER']),
        severity: z.enum(['INFO', 'ATTENTION']),
        text: z.string().max(500),
        reference: z.string().max(100),
      }),
    )
    .max(10),
});

/** AG-INSIGHT (WF-08): an Arabic narrative of a closed report period. */
export const InsightNarrativePayload = z.strictObject({
  narrative: z.string().max(2000),
  highlights: z.array(z.string().max(300)).max(6),
});

/** Work lists for the n8n workflows (scope ai:runs). Empty when the capability is unavailable. */
export const AiDocWorkResponse = z.strictObject({
  items: z.array(
    z.strictObject({
      attachment_id: Uuid,
      request_no: z.string(),
      media_type: z.enum(['application/pdf', 'image/png', 'image/jpeg']),
    }),
  ),
});
export const AiAttachmentContentResponse = z.strictObject({
  attachment_id: Uuid,
  media_type: z.enum(['application/pdf', 'image/png', 'image/jpeg']),
  data_base64: z.string(),
});
export const AiReviewWorkResponse = z.strictObject({
  items: z.array(
    z.strictObject({
      request_no: z.string(),
      cycle_id: Uuid,
      context: z.record(z.string(), z.unknown()),
    }),
  ),
});
export const AiInsightWorkResponse = z.strictObject({
  items: z.array(
    z.strictObject({ period: z.string(), context: z.record(z.string(), z.unknown()) }),
  ),
});

// Session API: suggestions and the assistant.
export const AiSuggestionDto = z.strictObject({
  id: Uuid,
  capability: AiCapability,
  subjectType: z.string(),
  subjectId: z.string(),
  promptVersion: z.string(),
  payload: z.unknown(),
  status: AiSuggestionStatus,
  decidedBy: Uuid.nullable(),
  decidedAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
});
export const AiSuggestionListQuery = z.strictObject({
  subjectType: z.enum(['attachment', 'purchase_request', 'report']),
  subjectId: z.string().min(1).max(100),
});
export const AiSuggestionListResponse = z.strictObject({ items: z.array(AiSuggestionDto) });
/** A person's decision on a suggestion. Accepting applies nothing: it records that it was useful. */
export const DecideAiSuggestionRequest = z.strictObject({
  decision: z.enum(['ACCEPTED', 'DISMISSED']),
});
/** AG-ASSIST (WF-07): a question about the caller's own requests. Nothing is stored (ND-16). */
export const AssistantAskRequest = z.strictObject({ question: z.string().trim().min(3).max(1000) });
export const AssistantAskResponse = z.strictObject({ answer: z.string(), runId: Uuid });
/** n8n WF-07's synchronous reply to the backend. */
export const AssistantWebhookReply = z.strictObject({
  answer: z.string().max(4000),
  input_tokens: z.number().int().min(0),
  output_tokens: z.number().int().min(0),
});

/**
 * Output schema per capability. ASSIST has none: its answers are returned to the asker and never
 * stored (ND-16). Output that doesn't match is not stored.
 */
export const AI_SUGGESTION_PAYLOADS: Partial<Record<z.infer<typeof AiCapability>, z.ZodType>> = {
  DOC: DocExtractionPayload,
  REVIEW: ReviewNotesPayload,
  INSIGHT: InsightNarrativePayload,
};
