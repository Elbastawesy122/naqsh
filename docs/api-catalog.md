<!-- GENERATED from packages/contracts/src. Do not edit by hand: run `UPDATE_CATALOG_DOCS=1 pnpm --filter @naqsh/contracts test`. -->

# API catalog

Source: `packages/contracts/src/api-catalog.ts` and `permissions.ts` (F1). Spec §8, §12.6, §14.3, §16, §23.3.

Every endpoint has an owner phase and an access rule. Permission checks are layer 2 of §8.1; project scope, record state and rules such as "not the requester" are enforced by the owning module (layers 3 and 4). Hiding a button is never a control (§17).

## Access rules

| Rule | Meaning |
| --- | --- |
| public | No session. Rate-limited; uniform responses where §14.2 requires them |
| password step done, MFA pending | Only the MFA endpoints work before MFA completes (§14.2) |
| any signed-in user | Full session with MFA; the module still applies scope and visibility |
| `permission` | The caller holds a role granting it (see the permission catalog) |
| step authority | Principal or valid delegate for that step at decision time (§7.3, §7.4); never the requester; always step-up |
| n8n key, scope | Integration service key with that scope, private network only (§12.6) |

## Endpoints

| Method | Path | Owner | Module | Access | Step-up | Request | Response | Summary |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/health` | F2 | core | public |  |  |  | Liveness and database check |
| GET | `/api/lookups/projects` | F2 | core | any signed-in user |  |  | `LookupResponse` | Short project list within the caller's scope |
| GET | `/api/lookups/suppliers` | F2 | core | any signed-in user |  |  | `LookupResponse` | ACTIVE suppliers for pickers |
| GET | `/api/lookups/users` | F2 | core | `users.manage` |  |  | `LookupResponse` | Short user list for admin pickers |
| GET | `/api/settings` | F2 | core | `settings.manage` |  |  |  | Configurable values (CFG-xx) |
| PATCH | `/api/settings/{key}` | F2 | core | `settings.manage` | yes | `UpdateSettingRequest` |  | Change a configurable value (audited) |
| GET | `/api/auth/signup` | F3 | auth | public |  |  | `SignupOptionsResponse` | Demo signup availability and selectable roles (DEMO_OPEN_SIGNUP) |
| POST | `/api/auth/signup` | F3 | auth | public |  | `SignupRequest` | `SignupResponse` | Demo self-registration with a chosen role (404 unless DEMO_OPEN_SIGNUP) |
| POST | `/api/auth/login` | F3 | auth | public |  | `LoginRequest` | `LoginResponse` | Password step of login |
| POST | `/api/auth/mfa/totp/verify` | F3 | auth | password step done, MFA pending |  | `TotpVerifyRequest` | `MeResponse` | Complete login with an authenticator code |
| POST | `/api/auth/mfa/email-otp/request` | F3 | auth | password step done, MFA pending |  |  | `UniformAcceptedResponse` | Send a fallback email OTP (D-39) |
| POST | `/api/auth/mfa/email-otp/verify` | F3 | auth | password step done, MFA pending |  | `EmailOtpVerifyRequest` | `MeResponse` | Complete login with the email OTP |
| POST | `/api/auth/invitations/accept` | F3 | auth | public |  | `AcceptInvitationRequest` |  | Set the password from a one-time invitation link |
| POST | `/api/auth/mfa/totp/enroll` | F3 | auth | password step done, MFA pending |  |  | `TotpEnrollResponse` | Start authenticator setup |
| POST | `/api/auth/mfa/totp/enroll/confirm` | F3 | auth | password step done, MFA pending |  | `TotpEnrollConfirmRequest` | `MeResponse` | Confirm authenticator setup |
| POST | `/api/auth/mfa/recovery` | F3 | auth | password step done, MFA pending |  | `EmailOtpVerifyRequest` | `TotpEnrollResponse` | Recover MFA with email OTP, then set up again; revokes all sessions (ND-13) |
| POST | `/api/auth/reauth` | F3 | auth | any signed-in user |  | `ReauthRequest` |  | Step-up: fresh MFA code valid 10 minutes (ND-11) |
| GET | `/api/auth/me` | F3 | auth | any signed-in user |  |  | `MeResponse` | Current user, roles and CSRF token |
| POST | `/api/auth/logout` | F3 | auth | any signed-in user |  |  |  | Revoke the current session |
| POST | `/api/auth/password/forgot` | F3 | auth | public |  | `ForgotPasswordRequest` | `UniformAcceptedResponse` | Send a reset link; same response for unknown emails |
| POST | `/api/auth/password/reset` | F3 | auth | public |  | `ResetPasswordRequest` |  | Reset the password; revokes all sessions (D-41) |
| GET | `/api/users` | A1 | auth | `users.manage` |  |  | `UserSummary` | List users |
| POST | `/api/users/invitations` | A1 | auth | `users.manage` |  | `InviteUserRequest` | `UserSummary` | Invite a user with regular roles |
| POST | `/api/users/{userId}/disable` | A1 | auth | `users.manage` |  | `DisableUserRequest` |  | Disable a user; revokes all sessions |
| POST | `/api/users/{userId}/enable` | A1 | auth | `users.manage` |  |  |  | Re-enable a user |
| POST | `/api/users/{userId}/roles` | A1 | auth | `users.manage` |  | `AssignRegularRoleRequest` |  | Assign a regular role (never to oneself) |
| DELETE | `/api/users/{userId}/roles/{role}` | A1 | auth | `users.manage` |  |  |  | Remove a regular role |
| POST | `/api/users/{userId}/invitation-link` | A1 | auth | `users.manage` |  |  |  | Admin-assisted reset before production email exists (ND-21) |
| GET | `/api/admin-requests` | A1 | auth | `admin_requests.read` |  |  | `AdminRequestDto` | Admin requests inbox |
| POST | `/api/admin-requests` | A1 | auth | `admin_requests.create` |  | `CreateAdminRequest` | `AdminRequestDto` | Request a sensitive role grant or a project reactivation |
| POST | `/api/admin-requests/{id}/approve` | A1 | auth | `admin_requests.decide` | yes | `DecideAdminRequest` | `AdminRequestDto` | Approve (not the requester or beneficiary) |
| POST | `/api/admin-requests/{id}/reject` | A1 | auth | `admin_requests.decide` | yes | `RejectAdminRequest` | `AdminRequestDto` | Reject with a reason |
| GET | `/api/lookups/project-managers` | A2 | projects | `projects.assign_managers` |  |  | `LookupResponse` | ACTIVE holders of the PM role, for assigning project managers (D-26) |
| GET | `/api/projects` | A2 | projects | `projects.read` |  |  | `ProjectDto` | List projects within scope |
| GET | `/api/projects/{projectId}` | A2 | projects | `projects.read` |  |  | `ProjectDto` | Project details |
| POST | `/api/projects` | A2 | projects | `projects.manage` |  | `CreateProjectRequest` | `ProjectDto` | Create a project |
| PATCH | `/api/projects/{projectId}` | A2 | projects | `projects.manage` |  | `UpdateProjectRequest` | `ProjectDto` | Rename a project |
| POST | `/api/projects/{projectId}/archive` | A2 | projects | `projects.manage` |  |  | `ProjectDto` | Archive (refused while requests are pending) |
| PUT | `/api/projects/{projectId}/managers` | A2 | projects | `projects.assign_managers` | yes | `AssignProjectManagersRequest` | `ProjectDto` | Assign primary and backup PM (D-26) |
| POST | `/api/projects/{projectId}/members` | A2 | projects | `projects.manage` |  | `AddProjectMemberRequest` |  | Add a requester to the project |
| DELETE | `/api/projects/{projectId}/members/{userId}` | A2 | projects | `projects.manage` |  |  |  | Remove a project member |
| GET | `/api/departments` | A2 | projects | any signed-in user |  |  | `DepartmentDto` | Department reference list |
| POST | `/api/departments` | A2 | projects | `projects.manage` |  | `CreateDepartmentRequest` | `DepartmentDto` | Add a department |
| PATCH | `/api/departments/{departmentId}` | A2 | projects | `projects.manage` |  | `UpdateDepartmentRequest` | `DepartmentDto` | Rename or deactivate a department |
| GET | `/api/suppliers` | A2 | suppliers | `suppliers.read` |  |  | `SupplierDto` | List suppliers |
| GET | `/api/suppliers/{supplierId}` | A2 | suppliers | `suppliers.read` |  |  | `SupplierDto` | Supplier details |
| POST | `/api/suppliers` | A2 | suppliers | `suppliers.manage` |  | `CreateSupplierRequest` | `SupplierDto` | Enter a supplier (PENDING_APPROVAL) |
| PATCH | `/api/suppliers/{supplierId}` | A2 | suppliers | `suppliers.manage` |  | `UpdateSupplierRequest` | `SupplierDto` | Edit supplier data; CR/VAT change requires re-approval |
| POST | `/api/suppliers/{supplierId}/approve` | A2 | suppliers | `suppliers.approve` | yes |  | `SupplierDto` | Approve a supplier |
| POST | `/api/suppliers/{supplierId}/reject` | A2 | suppliers | `suppliers.approve` | yes | `SupplierReasonRequest` | `SupplierDto` | Reject a supplier with a reason |
| POST | `/api/suppliers/{supplierId}/suspend` | A2 | suppliers | `suppliers.suspend` | yes | `SupplierReasonRequest` | `SupplierDto` | Suspend; freezes pending requests (D-23) |
| POST | `/api/suppliers/{supplierId}/reactivate` | A2 | suppliers | `suppliers.suspend` | yes | `SupplierReasonRequest` | `SupplierDto` | Reactivate with a reason |
| GET | `/api/requests` | B1 | requests | `requests.read` |  | `RequestListQuery` | `PurchaseRequestDto` | List requests within scope, ordered by priority |
| GET | `/api/requests/{requestNo}` | B1 | requests | `requests.read` |  |  | `PurchaseRequestDto` | Request details |
| POST | `/api/requests` | B1 | requests | `requests.create` |  | `CreateDraftRequest` | `PurchaseRequestDto` | Create a draft; number reserved now (ND-30) |
| PATCH | `/api/requests/{requestNo}` | B1 | requests | `requests.manage_own` |  | `UpdateDraftRequest` | `PurchaseRequestDto` | Edit a DRAFT or REJECTED request |
| POST | `/api/requests/{requestNo}/cancel` | B1 | requests | `requests.manage_own` |  | `CancelRequest` | `PurchaseRequestDto` | Cancel a DRAFT or REJECTED request with a reason |
| POST | `/api/requests/{requestNo}/supersede` | B1 | requests | `requests.create` |  | `SupersedeRequest` | `PurchaseRequestDto` | New draft from this request (supersedes, D-04) |
| GET | `/api/review-flags` | B1 | requests | `review_flags.read` |  |  | `ReviewFlagDto` | Duplicate and split alerts |
| POST | `/api/review-flags/{flagId}/review` | B1 | requests | `review_flags.review` |  | `ReviewFlagDecisionRequest` | `ReviewFlagDto` | Close an alert with a note (audited) |
| GET | `/api/requests/{requestNo}/attachments` | B2 | attachments | `requests.read` |  |  | `AttachmentDto` | Attachments visible to the caller (§8.3) |
| POST | `/api/requests/{requestNo}/attachments` | B2 | attachments | `requests.manage_own` |  | `UploadAttachmentFields` (multipart) | `AttachmentDto` | Upload (type, magic bytes, active content, 5 MB) |
| POST | `/api/requests/{requestNo}/attachments/upload-token` | B2 | attachments | `requests.manage_own` |  |  | `UploadTokenResponse` | Single-use direct-upload token (§14.4 fallback, T-05) |
| POST | `/api/attachments/{attachmentId}/upload-token` | B2 | attachments | `requests.manage_own` |  |  | `UploadTokenResponse` | Single-use direct-replace token (§14.4 fallback, T-05) |
| GET | `/api/attachments/{attachmentId}/download` | B2 | attachments | any signed-in user |  |  |  | Download through the backend after the §8.3 visibility check |
| POST | `/api/attachments/{attachmentId}/void` | B2 | attachments | `requests.manage_own` |  | `VoidAttachmentRequest` | `AttachmentDto` | Void (the original is kept) |
| POST | `/api/attachments/{attachmentId}/replace` | B2 | attachments | `requests.manage_own` |  | `UploadAttachmentFields` (multipart) | `AttachmentDto` | Replace (the original is kept) |
| POST | `/api/requests/{requestNo}/submit` | C1 | approvals | `requests.manage_own` |  | `SubmitRequest` | `PurchaseRequestDto` | Submit; opens cycle N with a full snapshot |
| POST | `/api/requests/{requestNo}/withdraw` | C1 | approvals | `requests.manage_own` |  | `WithdrawRequest` | `PurchaseRequestDto` | Withdraw for editing: cycle WITHDRAWN, request DRAFT (D-03) |
| POST | `/api/requests/{requestNo}/cancel-pending` | C1 | approvals | `requests.manage_own` |  | `CancelRequest` | `PurchaseRequestDto` | Requester cancels a PENDING_APPROVAL request |
| POST | `/api/requests/{requestNo}/cancel-approved` | C1 | approvals | `requests.cancel_approved` | yes | `CancelApprovedRequest` | `PurchaseRequestDto` | Cancel after approval (D-10, ND-01) |
| GET | `/api/requests/{requestNo}/timeline` | C1 | approvals | `requests.read` |  |  | `RequestTimelineResponse` | Every cycle with its steps and decisions |
| GET | `/api/approvals/inbox` | C1 | approvals | any signed-in user |  |  | `InboxResponse` | Steps the caller can decide now (principal or delegate) |
| POST | `/api/approvals/steps/{stepId}/decision` | C1 | approvals | step authority (principal or valid delegate) | yes | `StepDecisionRequest` | `ApprovalCycleDto` | Approve or reject a step (step-up, version check) |
| GET | `/api/delegations` | C2 | delegations | `delegations.read` |  |  | `DelegationDto` | Delegations the caller is party to (all for SM, Auditor) |
| POST | `/api/delegations` | C2 | delegations | `delegations.request` |  | `CreateDelegationFields` (multipart) | `DelegationDto` | Request a delegation with the signed document |
| POST | `/api/delegations/{delegationId}/approve` | C2 | delegations | `delegations.approve` | yes |  | `DelegationDto` | Approve (not the delegate); notifies parties |
| POST | `/api/delegations/{delegationId}/reject` | C2 | delegations | `delegations.approve` | yes | `RejectDelegationRequest` | `DelegationDto` | Reject with a reason |
| POST | `/api/delegations/{delegationId}/end` | C2 | delegations | `delegations.end_early` | yes | `EndDelegationRequest` | `DelegationDto` | End early with a reason (D-20) |
| GET | `/api/delegations/{delegationId}/document` | C2 | delegations | `delegations.read` |  |  |  | The signed delegation document (parties, SM, Auditor; audited) |
| GET | `/api/delegations/candidates` | C2 | delegations | `delegations.request` |  |  | `LookupResponse` | Active users who can be named as delegate (or delegator, for an Admin) |
| GET | `/api/audit-logs` | D1 | audit | `audit.read` |  | `AuditQuery` | `AuditLogPage` | Query the audit log |
| POST | `/api/audit-logs/verify` | D1 | audit | `audit.verify` |  |  | `AuditVerifyResponse` | Verify the hash chain |
| POST | `/api/audit-logs/export` | D1 | audit | `audit.export` | yes | `AuditExportRequest` | `AuditExportResponse` | Protected CSV export with manifest (D-37) |
| GET | `/api/legacy/requests` | D2 | legacy | `legacy.read` |  |  | `LegacyRequestDto` | Historical requests (read-only) |
| GET | `/api/legacy/requests/{legacyRequestId}` | D2 | legacy | `legacy.read` |  |  | `LegacyRequestDto` | Historical request with its review notes |
| POST | `/api/legacy/requests/{legacyRequestId}/notes` | D2 | legacy | `legacy.add_review_notes` |  | `AddLegacyReviewNoteRequest` |  | Add a review note (never edited) |
| GET | `/api/reports/summary` | E2 | reports | `reports.read` |  | `ReportQuery` | `ReportSummaryResponse` | Status, project, timing, overdue and exception figures |
| GET | `/api/reports/approver-performance` | E2 | reports | `reports.approver_performance` |  | `ReportQuery` | `ApproverPerformanceResponse` | Approver performance (D-57) |
| GET | `/api/reports/executive-dashboard` | E2 | reports | `reports.executive_dashboard` |  | `ReportQuery` | `ReportSummaryResponse` | Aggregated dashboard, no personal data |
| GET | `/api/notifications` | N1 | notifications | any signed-in user |  |  | `NotificationDto` | Own in-app notifications |
| POST | `/api/notifications/{notificationId}/read` | N1 | notifications | any signed-in user |  |  |  | Mark an own notification read |
| GET | `/api/integration/events` | N1 | notifications | `integration.manage` |  |  | `IntegrationEventDto` | Outbox events and their delivery state |
| POST | `/api/integration/events/{eventId}/resend` | N1 | notifications | `integration.manage` |  |  |  | Resend a DEAD event (audited) |
| GET | `/api/integration/failures` | N1 | notifications | `integration.manage` |  |  |  | Recorded workflow failures |
| POST | `/api/integration/failures/{failureId}/acknowledge` | N1 | notifications | `integration.manage` |  | `AcknowledgeFailureRequest` |  | Acknowledge a workflow failure |
| POST | `/integrations/v1/deliveries/claim` | N1 | notifications | n8n key, scope `deliveries` |  | `ClaimDeliveryRequest` | `ClaimDeliveryResponse` | Claim a delivery before sending (dedup) |
| POST | `/integrations/v1/deliveries/{deliveryId}/result` | N1 | notifications | n8n key, scope `deliveries` |  | `DeliveryResultRequest` |  | Record the delivery result |
| GET | `/integrations/v1/reports/{period}` | N2 | notifications | n8n key, scope `reports:read` |  |  | `PeriodReportResponse` | Period report figures for WF-02 |
| GET | `/integrations/v1/exceptions` | N2 | notifications | n8n key, scope `exceptions:read` |  |  | `ExceptionsResponse` | Open exceptions for WF-03 |
| POST | `/integrations/v1/failures` | N2 | notifications | n8n key, scope `failures:write` |  | `WorkflowFailureRequest` | `WorkflowFailureResponse` | Record a workflow failure from WF-04 |
| GET | `/api/retention-reviews` | D3 | ops | `retention.read` |  |  | `RetentionReviewListResponse` | Records due for disposal with review, hold and disposal-decision state |
| POST | `/api/retention-reviews/{reviewId}/review` | D3 | ops | `retention.review` | yes | `ReviewRetentionRequest` | `RetentionReviewDto` | Auditor marks an eligible record reviewed (audited) |
| POST | `/api/retention-reviews/{reviewId}/legal-hold` | D3 | ops | `retention.review` | yes | `SetLegalHoldRequest` | `RetentionReviewDto` | Auditor places or lifts a legal hold with a reason (audited) |
| POST | `/api/retention-reviews/{reviewId}/disposal-decision` | D3 | ops | `retention.decide_disposal` | yes | `DisposalDecisionRequest` | `RetentionReviewDto` | Senior Management approves or rejects disposal (refused while on hold) |
| GET | `/api/ai/settings` | AI1 | ai-support | `ai.manage_capabilities` |  |  | `AiSettingsResponse` | AI capability switches, caps and usage |
| PATCH | `/api/ai/settings/{capability}` | AI1 | ai-support | `ai.manage_capabilities` | yes | `UpdateAiSettingRequest` | `AiSettingDto` | Change an AI capability switch or cap (audited) |
| POST | `/api/ai/assistant/token` | AI1 | ai-support | any signed-in user |  |  | `AssistantTokenResponse` | Short-lived read-only assistant token (403 while ASSIST is unavailable) |
| GET | `/integrations/v1/ai/capabilities/{capability}` | AI1 | ai-support | n8n key, scope `ai:runs` |  |  | `AiCapabilityStatusResponse` | Whether a capability may run now (budget controller) |
| POST | `/integrations/v1/ai/runs` | AI1 | ai-support | n8n key, scope `ai:runs` |  | `StartAiRunRequest` | `StartAiRunResponse` | Reserve a run before calling the model (403 when unavailable) |
| POST | `/integrations/v1/ai/runs/{runId}/result` | AI1 | ai-support | n8n key, scope `ai:runs` |  | `FinishAiRunRequest` |  | Record a run outcome (numbers only, no text) |
| POST | `/integrations/v1/ai/suggestions` | AI1 | ai-support | n8n key, scope `ai:suggestions` |  | `RecordAiSuggestionRequest` | `RecordAiSuggestionResponse` | Store a schema-valid suggestion (invalid output is not stored) |
| GET | `/integrations/v1/ai/work/doc` | AG1 | ai-support | n8n key, scope `ai:runs` |  |  | `AiDocWorkResponse` | Quotations waiting for extraction (AG-DOC) |
| GET | `/integrations/v1/ai/attachments/{attachmentId}/content` | AG1 | ai-support | n8n key, scope `ai:runs` |  |  | `AiAttachmentContentResponse` | A QUOTATION file for extraction (allowed categories only) |
| GET | `/integrations/v1/ai/work/review` | AG2 | ai-support | n8n key, scope `ai:runs` |  |  | `AiReviewWorkResponse` | Submitted requests waiting for a compliance review (AG-REVIEW) |
| GET | `/integrations/v1/ai/work/insight` | AG4 | ai-support | n8n key, scope `ai:runs` |  |  | `AiInsightWorkResponse` | Closed report periods waiting for a narrative (AG-INSIGHT) |
| GET | `/api/ai/suggestions` | AG1 | ai-support | any signed-in user |  |  | `AiSuggestionListResponse` | AI suggestions on a subject the caller may see |
| POST | `/api/ai/suggestions/{suggestionId}/decision` | AG1 | ai-support | any signed-in user |  | `DecideAiSuggestionRequest` | `AiSuggestionDto` | Accept or dismiss a suggestion (applies nothing; audited) |
| POST | `/api/ai/assistant/ask` | AG3 | ai-support | any signed-in user |  | `AssistantAskRequest` | `AssistantAskResponse` | Ask the assistant about your own requests (read-only; nothing stored) |

Total: 119 endpoints. AI endpoints are added in AI1.

## Permission catalog (eight roles, §4.2, §8.2)

Roles: `REQUESTER`, `PROJECT_MANAGER`, `FINANCE_MANAGER`, `CEO`, `DEPUTY_CEO`, `SENIOR_MANAGEMENT`, `ADMIN`, `AUDITOR`. Scopes: own, project, all, operational (Admin, without financial attachments). Admin holds no financial permission (§4.4).

| Permission | Roles (scope) | Step-up | Financial | Spec | Condition |
| --- | --- | --- | --- | --- | --- |
| `requests.create` | REQUESTER (project), PROJECT_MANAGER (project) |  |  | §8.2 create request and edit its draft |  |
| `requests.manage_own` | REQUESTER (own), PROJECT_MANAGER (own) |  |  | §6.2 edit draft, submit, withdraw for editing, cancel own request | Only the requester of the record; status rules of §6.2 |
| `requests.read` | REQUESTER (own), PROJECT_MANAGER (project), FINANCE_MANAGER (all), CEO (all), DEPUTY_CEO (all), SENIOR_MANAGEMENT (all), ADMIN (operational), AUDITOR (all) |  |  | §8.2 view requests | ADMIN sees requests without financial attachments (§8.3) |
| `requests.cancel_approved` | FINANCE_MANAGER (all), SENIOR_MANAGEMENT (all) | yes | yes | §8.2 cancel an approved request (D-10, ND-01) | Mandatory reason |
| `approvals.decide_pm` | PROJECT_MANAGER (project) | yes | yes | §8.2 approve or reject the PM step | Primary PM of the project, or a valid delegate; never the requester |
| `approvals.decide_finance` | FINANCE_MANAGER (all) | yes | yes | §8.2 approve or reject the Finance step | Never the requester |
| `approvals.decide_ceo` | CEO (all) | yes | yes | §8.2 approve or reject the CEO step | DEPUTY_CEO only through a valid, time-bound delegation (D-19), never by role |
| `approvals.set_priority` | PROJECT_MANAGER (project) |  |  | §8.2 set priority (D-11, ND-03) | Within the PM step only |
| `delegations.request` | PROJECT_MANAGER (own), FINANCE_MANAGER (own), CEO (own), ADMIN (all) |  |  | §8.2 request a delegation | ADMIN only on behalf of the delegator, with the signed document |
| `delegations.approve` | SENIOR_MANAGEMENT (all) | yes |  | §8.2 approve a delegation | Not the delegate (D-15) |
| `delegations.end_early` | PROJECT_MANAGER (own), FINANCE_MANAGER (own), CEO (own), SENIOR_MANAGEMENT (all) | yes |  | §8.2 end a delegation early (D-20) | own = the delegator; mandatory reason |
| `delegations.read` | PROJECT_MANAGER (own), FINANCE_MANAGER (own), CEO (own), DEPUTY_CEO (own), REQUESTER (own), SENIOR_MANAGEMENT (all), AUDITOR (all), ADMIN (own) |  |  | §8.3 delegation records and documents | own = delegator or delegate (ADMIN: requests it filed); documents per §8.3 |
| `suppliers.manage` | ADMIN (all) |  |  | §8.2 enter a supplier and edit its data (D-24) |  |
| `suppliers.approve` | FINANCE_MANAGER (all) | yes | yes | §8.2 approve a new supplier (ND-04) |  |
| `suppliers.suspend` | FINANCE_MANAGER (all), SENIOR_MANAGEMENT (all) | yes | yes | §8.2 suspend and reactivate a supplier | Mandatory reason |
| `suppliers.read` | FINANCE_MANAGER (all), CEO (all), DEPUTY_CEO (all), SENIOR_MANAGEMENT (all), ADMIN (all), AUDITOR (all) |  |  | §9.1 supplier records (requesters pick ACTIVE suppliers through the lookup) |  |
| `projects.manage` | ADMIN (all) |  |  | §8.2 create, archive and request reactivation of a project; members; departments |  |
| `projects.assign_managers` | SENIOR_MANAGEMENT (all) | yes |  | §8.2 assign the primary and backup PM (D-26) |  |
| `projects.read` | REQUESTER (project), PROJECT_MANAGER (project), FINANCE_MANAGER (all), CEO (all), DEPUTY_CEO (all), SENIOR_MANAGEMENT (all), ADMIN (all), AUDITOR (all) |  |  | §9.2 project records |  |
| `users.manage` | ADMIN (all) |  |  | §8.2 invite and disable users, assign regular roles | Regular roles only (REQUESTER, PROJECT_MANAGER); never the actor's own roles |
| `admin_requests.create` | ADMIN (all) |  |  | §8.2 request a sensitive role grant; request project reactivation |  |
| `admin_requests.decide` | SENIOR_MANAGEMENT (all) | yes |  | §8.2 approve a sensitive role grant or project reactivation (D-36, ND-10) | Not the requester and not the beneficiary |
| `admin_requests.read` | ADMIN (own), SENIOR_MANAGEMENT (all) |  |  | §23.6 A1 admin requests inbox |  |
| `review_flags.review` | FINANCE_MANAGER (all) |  | yes | §8.2 review duplicate and split alerts |  |
| `review_flags.read` | FINANCE_MANAGER (all), SENIOR_MANAGEMENT (all), AUDITOR (all) |  |  | §8.2 read duplicate and split alerts |  |
| `reports.read` | PROJECT_MANAGER (project), FINANCE_MANAGER (all), CEO (all), DEPUTY_CEO (all), SENIOR_MANAGEMENT (all), ADMIN (operational), AUDITOR (all) |  |  | §8.2 other reports |  |
| `reports.approver_performance` | FINANCE_MANAGER (all), SENIOR_MANAGEMENT (all) |  |  | §8.2 approver performance report (D-57) |  |
| `reports.executive_dashboard` | FINANCE_MANAGER (all), CEO (all), DEPUTY_CEO (all), SENIOR_MANAGEMENT (all) |  |  | §8.2 senior management dashboard |  |
| `audit.read` | SENIOR_MANAGEMENT (all), ADMIN (all), AUDITOR (all) |  |  | §8.2 read the audit log |  |
| `audit.verify` | AUDITOR (all) |  |  | §8.2 verify the audit chain |  |
| `audit.export` | AUDITOR (all) | yes |  | §8.2 protected audit export (D-37) |  |
| `legacy.read` | FINANCE_MANAGER (all), CEO (all), DEPUTY_CEO (all), SENIOR_MANAGEMENT (all), AUDITOR (all) |  |  | §8.2 historical data |  |
| `legacy.add_review_notes` | AUDITOR (all) |  |  | §8.2 historical data review notes |  |
| `integration.manage` | ADMIN (all) |  |  | §8.2 integration screen and resending failed events |  |
| `settings.manage` | ADMIN (all) | yes |  | §16.3 change configurable values (CFG-xx) |  |
| `retention.read` | AUDITOR (all), SENIOR_MANAGEMENT (all) |  |  | §20.3 records due for disposal (OD-6) |  |
| `retention.review` | AUDITOR (all) | yes |  | §20.3 review eligible records and place or lift a legal hold (OD-6: Auditor) |  |
| `retention.decide_disposal` | SENIOR_MANAGEMENT (all) | yes |  | §20.3 approve or reject disposal (OD-6: Senior Management); not while on legal hold | Reviewed by the Auditor and not on legal hold; execution waits for EX-11 |
| `ai.manage_capabilities` | ADMIN (all) | yes |  | §8.2 AI capability switches (endpoints arrive in AI1) |  |

## Attachment visibility (§8.3)

Delegation documents are visible only to the delegator, the delegate, SENIOR_MANAGEMENT and AUDITOR.

| Role | Before submission | During approval | After closing |
| --- | --- | --- | --- |
| REQUESTER | own | own | own |
| PROJECT_MANAGER | own | project | project |
| FINANCE_MANAGER | false | true | true |
| CEO | false | ceo_step | true |
| DEPUTY_CEO | false | ceo_step | true |
| SENIOR_MANAGEMENT | false | true | true |
| AUDITOR | false | true | true |
| ADMIN | false | false | false |
