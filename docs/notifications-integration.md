# N1: n8n integration and event notifications

| Item   | Value                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------- |
| Phase  | N1 (§23.7)                                                                                              |
| Spec   | §12.1, §12.2, §12.5, §12.6, §12.7, D-47, D-48, ND-34, T-08                                              |
| Code   | `apps/api/src/modules/notifications/*`, `n8n/src/*`, `n8n/workflows/wf-01-notification-dispatcher.json` |
| Status | Implemented and tested locally. Live activation: see §6                                                 |

## 1. ADR-N1-01: n8n is reached over public HTTPS, not the private network

**Context.** §12.1 and §12.6 put the API and n8n in the same Railway project and keep webhooks and
`/integrations/v1` on the private network. The owner's existing n8n (template "N8N (w/ workers)",
2026-11-17 inventory) runs in another Railway project, `friendly-clarity`. Railway private
networking only works inside one project. On 2026-11-17 the owner chose to use this instance over
public HTTPS with HMAC, at no extra cost, rather than create a second n8n in the `naqsh` project.

**Decision.** Each direction keeps the spec's controls and adds compensating ones for the public
path:

| Direction                      | Controls                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API → n8n (WF-01 webhook)      | HTTPS only (config refuses `http` except localhost). HMAC-SHA256 `x-naqsh-signature` over `${timestamp}.${body}` plus `x-naqsh-timestamp` (§12.6). Also `x-naqsh-webhook-token`, which the webhook checks with an n8n **Header Auth credential** (the ND-34 path; see T-08 below).                                                                                                                     |
| n8n → API (`/integrations/v1`) | HTTPS. Bearer service key `nqk_…` (256 bits). Only its SHA-256 is stored in `integration_clients`. Per-route scopes come from the F1 catalog. The router refuses any request with an `Origin` header or a session cookie (so browsers can't use it), has its own rate limit (600/min) and a 100 KB body limit. The key gets 401 on every `/api` route, and `/api` also needs the Vercel origin secret. |
| Forged-webhook resistance      | WF-01 never trusts the webhook body for recipients or content. The **claim** endpoint returns the authoritative recipient email and the event `data`/`links` from the outbox. It refuses unknown `event_id`s and recipients that aren't on the stored event. A forged or replayed webhook therefore can't email anyone or change any text.                                                             |

`/integrations/v1` is mounted before the origin-secret middleware (n8n doesn't come through Vercel).
Vercel rewrites only `/api/*`, so these paths are never served on the web origin.

**T-08 result.** n8n's Code node can't verify the HMAC without `NODE_FUNCTION_ALLOW_BUILTIN=crypto`
and `$env` access, which would loosen the instance's hardening. WF-01 therefore authenticates with
the ND-34 Header Auth credential. The signature is still sent and can be enabled later without any
backend change. The claim-based authority above removes the risk ND-34 guarded against.

## 2. Outbox sender (D-48, §12.7)

- `notifications.outbox-sender` scheduler job, every 5 s, one run at a time across instances
  (advisory lock).
- Each run picks up to 20 due rows with `FOR UPDATE SKIP LOCKED` in a single `UPDATE … RETURNING`
  that also **leases** them (`next_attempt_at` = now + 6 min). It sends outside any transaction, so
  no row lock is held during HTTP. If a run crashes, its rows become due again when the lease ends.
- Timeout 15 s, `redirect: 'error'`. A 2xx response sets `DISPATCHED`. Anything else sets
  `RETRYING` on the CFG-11 schedule (30 s, 2 min, 10 min, 30 min, 1 h, then every 3 h).
- After CFG-11 `max_event_age_hours` (24 h) counted from `retry_since ?? created_at`, the event
  becomes `DEAD`. In the same transaction, every active Admin gets an in-app notice
  (`integration.event_dead`, URGENT), written by the backend and never through n8n.
- An event past `expires_at` becomes `EXPIRED` and is never sent (stale reminders).
- `last_error` holds only `HTTP <status>`, a timeout, or the network error name. Response bodies
  and headers are never stored.
- With `N8N_WEBHOOK_URL/SECRET/TOKEN` unset, the sender is idle and events wait as `PENDING`. They
  are never lost: approval works without n8n (§12.7 step 1). Setting only some of the three fails
  startup.
- Migration `0005_outbox_retry_since`: an Admin resend of a DEAD event sets `retry_since = now`, so
  the event gets a fresh 24 h window and `created_at` stays factual.

## 3. Delivery claim (dedup, §12.7)

`POST /integrations/v1/deliveries/claim {event_id, recipient, channel:'email'}`, scope `deliveries`:

| State of `(event_id, recipient, EMAIL)`                | Answer                                                         |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| none                                                   | `claimed` + `delivery_id` + recipient `{name,email}` + `event` |
| `SENT`                                                 | `already_sent` (WF-01 skips)                                   |
| `FAILED`, or `CLAIMED` for more than 2 min (abandoned) | taken over atomically → `claimed`                              |
| `CLAIMED` less than 2 min ago (another run)            | 409 → WF-01 fails → the backend retries later (no double send) |
| unknown event / recipient not on the event             | 404                                                            |
| `EXPIRED` event                                        | 409                                                            |

`POST /integrations/v1/deliveries/{id}/result` records `sent` (with the provider id) or `failed`.
Repeating an identical `sent` result is a no-op. Resend is also called with an `Idempotency-Key`
(`naqsh-<event>-<delivery>`), so a retried send within 24 h is a single email.

## 4. Session-side endpoints and screens

| Endpoint                                          | Who                  | Notes                                                    |
| ------------------------------------------------- | -------------------- | -------------------------------------------------------- |
| `GET /api/notifications?unread=&limit=`           | signed-in user, own  | `{ items: NotificationDto[], unreadCount }`              |
| `POST /api/notifications/{id}/read`               | own only (else 404)  | idempotent                                               |
| `GET /api/integration/events?status=&limit=`      | `integration.manage` | `{ items: IntegrationEventDto[], counts }`               |
| `POST /api/integration/events/{id}/resend`        | `integration.manage` | DEAD only (else 409). Audited `integration.event_resent` |
| `GET /api/integration/failures?acknowledged=`     | `integration.manage` | WF-04 records (N2)                                       |
| `POST /api/integration/failures/{id}/acknowledge` | `integration.manage` | Audited `integration.failure_acknowledged`               |

## 5. WF-01 Notification Dispatcher

Source: `n8n/src/workflows.mjs` plus the Code-node bodies in `n8n/src/code/`. `node n8n/build.mjs`
writes the export. `pnpm check:n8n-workflows` fails CI if the export differs from the source, a
connection points at a missing node, a credential uses anything but a `@credential:<name>`
placeholder, or the file contains anything that looks like a key or bearer token.

```
Webhook (POST /webhook/naqsh-wf01, Header Auth, respond after last node)
 → Config (naqsh_api_base, mail_from: @config placeholders filled at deploy)
 → Validate event (envelope, version 1, known type; 1 item per recipient)
 → Needs email? ── no (attachment.accepted, audit.daily_pin, report.period_closed) → 200
 → Claim delivery (retry 3×, 10 s) → Claimed? ── already_sent → 200
 → Render email (Arabic RTL, HTML-escaped, from the claim response)
 → Send via Resend (Idempotency-Key, retry 2×, 15 s)
     ├─ ok    → Record sent
     └─ error → Record failed → Fail execution (500 → backend retry)
```

A known event with an **empty recipient list** is acknowledged without email (`kind: 'ack'`,
`reason: 'no_recipients'`). The backend chooses recipients from active role holders (§12.5). When
nobody holds the role yet (for example no Auditor for `audit.daily_pin`, no Finance Manager for
`supplier.pending_approval`), the event still completes as DISPATCHED. Before the 2026-11-17 fix it
failed every retry, went DEAD after 24 h, and made WF-04 raise "فشل تنفيذ Naqsh WF-01" on every
attempt. A missing or non-array `recipients` field still fails the run.

Settings: successful executions are not saved and failed ones are (§12.6 hardening). Unknown event
types or versions fail the execution, so the event goes through backend retries to DEAD and the
Admin notice instead of disappearing.

| Credential (n8n, Header Auth) | Header                        | Holds                                       |
| ----------------------------- | ----------------------------- | ------------------------------------------- |
| `Naqsh WF-01 Webhook Token`   | `x-naqsh-webhook-token`       | same value as the API's `N8N_WEBHOOK_TOKEN` |
| `Naqsh Integration API`       | `Authorization: Bearer nqk_…` | key from `create-integration-client`        |
| `Resend API`                  | `Authorization: Bearer re_…`  | Resend API key (owner's Resend account)     |

## 6. Configuration and live activation

API variables: `N8N_WEBHOOK_URL` (https://<n8n>/webhook/naqsh-wf01), `N8N_WEBHOOK_SECRET` (≥ 32
chars), `N8N_WEBHOOK_TOKEN` (≥ 32 chars). Issue the n8n key with
`node dist/create-integration-client.js --name n8n --scopes deliveries,reports:read,exceptions:read,failures:write`.
It prints the key once, for the n8n credential only.

Live activation needs the API deployed on Railway (so n8n can reach the claim endpoint), the n8n
public-API key (to create the workflow and credentials), and a Resend API key. Until EX-08, mail
goes only to Resend test addresses or the Resend account owner (§12.1).

## 7. Acceptance (§23.7 N1)

| Criterion                                                         | Evidence                                                                                           |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Synthetic event of each type → correct email                      | `tooling/__tests__/n8n-wf01.test.mjs`: every email type rendered from a claim; live run pending §6 |
| Stopping n8n loses no event                                       | `integration.db.test.ts` "keeps the event when n8n is down…", "unreachable webhook"                |
| No duplicates                                                     | claim / already_sent / 409-concurrent tests; Resend Idempotency-Key                                |
| Wrong signature/key refused                                       | missing / malformed / unknown / out-of-scope key tests; WF-01 Header Auth                          |
| n8n key refused on business routes and from the public web origin | "does not accept the n8n key on business routes"; browser-Origin refusal test                      |
| T-08                                                              | §1: public path with ADR-N1-01 controls; ND-34 header plus claim authority                         |

## 8. N2: scheduling, escalation and monitoring

Business timing stays in the backend (§12.2). The scheduler writes events, and n8n only delivers
them. Every generator has a deterministic idempotency key, so a rerun or a second instance writes
nothing new.

| Job (every 15 min)             | Writes                                                               | Rule source                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notifications.follow-up`      | `approval.reminder_due:{step}:{n}`, `approval.step_escalated:{step}` | F5 `evaluateStepFollowUp` (CFG-04/05/06). Recipients come from F5 `determineEligibleApprovers` (principal + effective delegates, never the requester) |
|                                | `delegation.expiring_soon:{id}`, `delegation.ended:{id}:EXPIRED`     | F5 `evaluateDelegationExpiry` (CFG-07). Delegator and delegate                                                                                        |
| `notifications.report-periods` | `report.period_closed:{period}`                                      | CFG-13 day/time (Riyadh) for weekly; first business day (CFG-04) for monthly; CFG-13 roles                                                            |

- After downtime, only the **latest** due reminder is written (no burst). A period that closed more
  than 24 h ago is not reported (no backfill).
- Escalation is a notification only. The tests assert that the step, approver and order are
  unchanged.
- Reminders expire after 24 h (a stale reminder becomes EXPIRED, §12.7).

### Integration endpoints

| Endpoint                                 | Scope             | Behaviour                                                                                                                                                                                                                                                                     |
| ---------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /integrations/v1/reports/{period}`  | `reports:read`    | Aggregates of a **closed** period (E2 `periodSummary`). 409 if the period hasn't ended, 404 for an invalid label                                                                                                                                                              |
| `GET /integrations/v1/exceptions`        | `exceptions:read` | Open exceptions with the alert due now (`alert:<key>:<n>`, n = CFG-15 intervals since first seen) and the recipients not yet told. Types: OUTBOX_DEAD, OUTBOX_BACKLOG (> 30 min), BACKUP_FAILED, WORKFLOW_FAILED (unacknowledged), REVIEW_FLAG_OPEN (> 24 h, Finance Manager) |
| `POST /integrations/v1/deliveries/claim` | `deliveries`      | Also accepts `{alert_key, recipient}`. Only a currently due alert and listed recipient can be claimed. Same CLAIMED/SENT/FAILED rules                                                                                                                                         |
| `POST /integrations/v1/failures`         | `failures:write`  | Records once (unique workflow + execution, `duplicate` otherwise) and notifies Admins in-app at once                                                                                                                                                                          |

### Workflows

| Workflow                            | Trigger                                     | Flow                                                                                    |
| ----------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------- |
| Naqsh WF-01 Notification Dispatcher | Webhook                                     | email events; `audit.daily_pin` emailed (D1 recipients); `report.period_closed` → WF-02 |
| Naqsh WF-02 Periodic Reports        | Execute Workflow (from WF-01)               | claim → fetch period figures → Arabic report → Resend → record                          |
| Naqsh WF-03 Exceptions Monitor      | Schedule, every 15 min                      | fetch due alerts → claim each (alert, recipient) → Arabic alert → Resend → record       |
| Naqsh WF-04 Error Handler           | Error Trigger (error workflow of WF-01..03) | build failure record (message only) → `POST /failures`                                  |

**Spec deviations (documented):**

- WF-02 doesn't run its own n8n schedule. The backend decides period close (CFG-13 is configurable
  and uses the business-day calendar) and WF-01 hands the event to WF-02. This is the same
  principle as reminders (§12.2), and it gives "once per period" through the idempotency key and
  claims.
- The daily audit pin is emailed by WF-01, because D1 emits it as an event with backend-chosen
  recipients, rather than through WF-03 polling.

## 9. Live state (production n8n, 2026-11-17)

| Workflow                            | n8n id             | State  |
| ----------------------------------- | ------------------ | ------ |
| Naqsh WF-01 Notification Dispatcher | `bZAlMHh7jAGKqPul` | Active |
| Naqsh WF-02 Periodic Reports        | `Eo2jsu4eao4zBBzR` | Active |
| Naqsh WF-03 Exceptions Monitor      | `nH2W0ted4t4ff0OG` | Active |
| Naqsh WF-04 Error Handler           | `Tpr78tkWyvYzSXvn` | Active |

Credentials (Header Auth, names only): `Naqsh WF-01 Webhook Token` (`iVYVJb1XxXbTrW8a`),
`Naqsh Integration API` (`jGLUwjCeFPL5zRjc`), `Resend API` (`7lAu10Y9jtoYHifQ`). Deployed with
`node n8n/deploy.mjs --activate` from the repository source. The owner's 12 other workflows and 8
credentials were not touched. An archived duplicate "Naqsh WF-01" (`Ddb7wIj5OcPKQQIH`, not created by
the deploy tool) was left as is.

Live tests against the production webhook (2026-11-17):

| Test                                                | Result                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------- |
| No token / wrong token                              | 403 / 403                                                                 |
| Ack-only event (`attachment.accepted`), valid token | 200, no email                                                             |
| Forged `request.approved`, valid token, unknown id  | Claim refused (404) → execution failed → 500 (the backend would retry)    |
| WF-04 on that failure                               | Recorded in Naqsh (`POST /failures` for the same execution → `duplicate`) |
| WF-03 schedule (every 15 min)                       | No error executions                                                       |

### 2026-11-17 incident: "فشل تنفيذ Naqsh WF-01 Notification Dispatcher"

| Root cause                                                                                                                                                                                                   | Evidence                                                                                                                                                                            | Fix                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| WF-01 rejected events whose recipient list was empty. The demo had no Auditor, Senior Management or Finance Manager, so `audit.daily_pin` and `supplier.pending_approval` were emitted with `recipients: []` | n8n executions 470–518 failed at _Validate event_ ("Invalid envelope: recipients"); their webhook bodies had 0 recipients. Each try returned 500 and WF-04 recorded it              | #28: an empty list on a known type is acknowledged (`no_recipients`); workflows redeployed 22:06                    |
| The API stalled at its 300 MB memory cap: Argon2id sign-ins (19 MiB each) were kept by glibc per-thread arenas, and the V8 heap was allowed 200 MB                                                           | Railway metrics: 307 MB with the CPU pinned at 0.1 vCPU (21:36–21:54 and 22:16–22:20); 502 on every route; WF-03 "connection aborted"; memory rose in steps of 20–30 MB per sign-in | #28 heap 128 MB; #29 `MALLOC_ARENA_MAX=2`, fixed mmap/trim threshold 128 KiB. After: 118–122 MB through 20 sign-ins |

Production verification after the fixes (2026-11-17, safe demo accounts and data):

| Check                                                | Result                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workflows vs repository source                       | WF-01..04 **Active**; nodes and Code bodies identical to `main` before and after the deploy (no drift)                                           |
| Stuck recipient-less `audit.daily_pin` (4th attempt) | **DISPATCHED** on its next scheduled retry, with no code change on the backend                                                                   |
| New `supplier.pending_approval` → Finance Manager    | DISPATCHED on attempt 1; Resend send recorded (claim replay → `already_sent`); in-app notice present                                             |
| n8n unavailable (WF-01 deactivated briefly)          | Event RETRYING `HTTP 404 from WF-01`, not lost; after reactivation → DISPATCHED on attempt 2                                                     |
| Webhook auth                                         | no token 403, wrong token 403, valid token 200                                                                                                   |
| Integration API auth                                 | no key 401, wrong key 401, n8n key on `/api/suppliers` 403, recipient not on the event 404                                                       |
| WF-03 (22:30 run)                                    | 1 × `GET /exceptions`, 34 claims, 34 results; outbox backlog alert raised to the Admins (EX-08 gate applied)                                     |
| Sign-in rate limit after the memory fix              | Unchanged: 429 after the per-email limit                                                                                                         |
| Outbox at 22:50 UTC                                  | 4 DISPATCHED (including 3 that had failed before the fix); 1 `audit.daily_pin` from 17:17 RETRYING on its 3 h step, still within its 24 h window |
| WF-04 failure records                                | 16 pre-fix records acknowledged by a demo Admin after the fix (audited; still listed under acknowledged); 0 new failures since 22:06             |
| API memory over 20 min after #29                     | 118–135 MB (cap 300 MB)                                                                                                                          |

**EX-08 gate (mail allowlist).** Until the company domain is verified, Resend delivers only to the
inbox that owns the Resend account. The Config node's `mail_allowlist` (deploy default: that inbox and
Resend's sink `delivered@resend.dev`) decides who may be emailed. Any other recipient's delivery is
recorded `failed: EX-08 pending` and the run completes. This avoids retry storms and false "sent"
records. In-app notifications are unaffected (§12.1). After EX-08: verify the domain in Resend, set
`MAIL_FROM` on the API and `NAQSH_MAIL_FROM` / `NAQSH_MAIL_ALLOWLIST=*`, and redeploy the workflows.
WF-03 doesn't fail its run on a failed send (the alert is re-claimed next cycle). This prevents
WF-04 from feeding WF-03 a new failure every 15 minutes.
