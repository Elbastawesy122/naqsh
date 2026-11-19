# AI support foundation (AI1)

> **AI implementation is deferred. AI capabilities are not live in Production and are marked Coming
> Soon until a separate explicit activation task is approved.** (Owner, 2026-11-19.) The AI1 foundation
> is deployed with every capability off and the release gate closed; `/admin/ai` shows "قريبًا" and offers
> no control that could enable anything. The AG1–AG4 work (PR #39) is paused as a draft and is not merged
> or deployed; no provider key is configured and no AI workflow exists in n8n.

| Item        | Value                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------- |
| Phase       | AI1 (Release 2). Dependencies N1, B2: met                                                       |
| Spec        | §13.1–13.2, §15.2, §23.6 AI1; CFG-14, ND-16, ND-18                                              |
| Status      | Implemented. **Every capability is off, and the release gate is closed in every deployment**    |
| Live AI use | Not before I5: EX-13 (provider terms review) and EX-18 (monthly cost cap) are still outstanding |

## 1. What AI1 adds

AI1 is the framework only. No capability does anything yet; AG1–AG4 build the capabilities on it.

| Part                    | Where                                                        | What it does                                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tables (migration 0006) | `ai_settings`, `ai_runs`, `ai_suggestions`                   | Switches and caps (4 rows, seeded **disabled**); one row per run with **numbers only**; schema-valid suggestions with a human decision. The app role has no DELETE on any of them                                       |
| Release gate            | API env `AI_CAPABILITIES_RELEASED` (default `false`)         | While false, no capability can be enabled or run, whatever its switch says. Set it only after I5                                                                                                                        |
| Budget controller       | `ai.service.ts` `unavailableReason`                          | First failing check: `NOT_RELEASED` → `DISABLED` → `COST_CAP_UNSET` → daily runs → monthly runs → monthly USD cost. Caps count **reserved** runs; the reservation locks the capability row                              |
| Admin screen            | `/admin/ai` (`ai.manage_capabilities`, Admin)                | State, caps and usage per capability. Changes need a reason and step-up MFA, and are audited (`ai.setting_changed`). Enabling needs the gate **and** a monthly cost cap (also a DB CHECK)                               |
| n8n records             | `/integrations/v1/ai/*` (scopes `ai:runs`, `ai:suggestions`) | Capability status, reserve a run (403 when unavailable), record its numbers, store a suggestion. Output that doesn't match the capability's Zod schema is **not stored** (400), and the run is marked `OUTPUT_REJECTED` |
| Assistant token         | `POST /api/ai/assistant/token`                               | 5 minutes, read-only, bound to the asking user (stored hashed in `one_time_tokens`, purpose `ASSISTANT`). 403 while ASSIST is unavailable. `verifyAssistantToken` is exported for AG3                                   |
| Allowed categories      | `AI_READABLE_ATTACHMENT_CATEGORIES` (contracts)              | `QUOTATION` only. AG1's read endpoint must refuse every other category                                                                                                                                                  |
| Reference workflow      | `n8n/workflows/ai-reference.json`                            | Status → reserve → AI Agent + structured output parser → suggestion → run result. **Not deployed**: `n8n/deploy.mjs` deploys only `Naqsh WF-*`. The chat-model node is attached after AI2 picks the provider            |

Output schemas: only `DOC` has one in AI1 (`DocExtractionPayload`, the AG-DOC fields with a
confidence per field). A capability without a schema stores nothing until its AG phase adds one.

Deliberately not in AI1:

- **`ai.suggestion.ready` isn't emitted.** WF-01 rejects event types it has no template for, so
  emitting it would change a live workflow, and no capability can run before I5 anyway. AG1 adds the
  producer together with the WF-01 template.
- No provider credential and no model call anywhere. The provider is chosen in AI2 (T-15, ND-18).
- No capability read endpoints (`/ai/attachments/{id}/content`, review context, assistant tools).
  Each comes with its AG phase.

## 2. Acceptance criteria (§23.6 AI1)

| Criterion                                         | Evidence (`apps/api/src/modules/ai-support/__tests__/ai.db.test.ts`, CI disposable PostgreSQL) |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| No integration endpoint changes business data     | Purchase requests, attachments and the outbox stay empty after every AI call                   |
| Output that doesn't match the schema isn't stored | 400, no `ai_suggestions` row, run `OUTPUT_REJECTED`, and the response doesn't echo the value   |
| A disabled capability answers 403                 | Gate closed or switch off: run reservation 403, nothing stored; assistant token 403            |
| Reaching a cap stops the capability               | Daily run cap (reserved runs) and monthly cost cap both turn the status to unavailable (403)   |
| No document text in the records                   | `ai_runs` has numeric/label columns only (checked against `information_schema`)                |

Also tested: only Admin reads or changes switches; a change without fresh step-up is refused
(`REAUTH_REQUIRED`); enabling before the gate or without a cost cap is refused (422); a key
without an `ai:*` scope is refused; the assistant token expires after 5 minutes. Unit tests cover
the decision order, exact USD arithmetic and Riyadh day/month boundaries.

## 3. Turning AI on later (owner steps, after I5)

1. EX-13 provider terms reviewed and EX-18 monthly cost cap approved (owner).
2. AI2: provider chosen by evaluation, and the chat-model credential created in n8n (never in the
   repository).
3. Railway `naqsh-api`: `AI_CAPABILITIES_RELEASED=true`, then redeploy.
4. Create an integration client with the `ai:runs` and `ai:suggestions` scopes
   (`create-integration-client --scopes ai:runs,ai:suggestions`) and store its key in n8n.
5. `/admin/ai`: set the caps and the approved cost cap, then enable one capability at a time, once
   its AG phase has shipped.
