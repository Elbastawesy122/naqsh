-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "authority" AS ENUM ('PM', 'FINANCE', 'CEO');

-- CreateEnum
CREATE TYPE "cycle_status" AS ENUM ('ACTIVE', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'CANCELLED');

-- CreateEnum
CREATE TYPE "step_status" AS ENUM ('WAITING', 'PENDING', 'APPROVED', 'REJECTED', 'CLOSED');

-- CreateEnum
CREATE TYPE "approval_decision" AS ENUM ('APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "blocked_reason" AS ENUM ('SUPPLIER_SUSPENDED', 'NO_ELIGIBLE_APPROVER');

-- CreateEnum
CREATE TYPE "attachment_category" AS ENUM ('QUOTATION', 'EXCEPTION_SUPPORT', 'SUPPORTING', 'DELEGATION_DOC', 'LEGACY_EVIDENCE');

-- CreateEnum
CREATE TYPE "attachment_validation_status" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "attachment_scan_status" AS ENUM ('NOT_SCANNED');

-- CreateEnum
CREATE TYPE "attachment_status" AS ENUM ('ACTIVE', 'VOIDED', 'REPLACED');

-- CreateEnum
CREATE TYPE "audit_actor_type" AS ENUM ('PRINCIPAL', 'DELEGATE', 'SYSTEM', 'INTEGRATION');

-- CreateEnum
CREATE TYPE "retention_review_status" AS ENUM ('PENDING', 'REVIEWED');

-- CreateEnum
CREATE TYPE "role" AS ENUM ('REQUESTER', 'PROJECT_MANAGER', 'FINANCE_MANAGER', 'CEO', 'DEPUTY_CEO', 'SENIOR_MANAGEMENT', 'ADMIN', 'AUDITOR');

-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('INVITED', 'ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "one_time_token_purpose" AS ENUM ('INVITE', 'RESET', 'EMAIL_OTP', 'ASSISTANT', 'UPLOAD');

-- CreateEnum
CREATE TYPE "admin_request_type" AS ENUM ('ROLE_GRANT', 'PROJECT_REACTIVATION');

-- CreateEnum
CREATE TYPE "admin_request_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "outbox_status" AS ENUM ('PENDING', 'RETRYING', 'DISPATCHED', 'DEAD', 'EXPIRED');

-- CreateEnum
CREATE TYPE "delegation_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'ENDED_EARLY');

-- CreateEnum
CREATE TYPE "legacy_flag" AS ENUM ('DUPLICATE_CANDIDATE', 'APPROVAL_EVIDENCE_INCOMPLETE', 'IDENTITY_UNVERIFIED', 'DELEGATION_DOC_NEEDED');

-- CreateEnum
CREATE TYPE "legacy_verification_status" AS ENUM ('UNVERIFIED', 'NEEDS_REVIEW', 'REVIEWED');

-- CreateEnum
CREATE TYPE "delivery_channel" AS ENUM ('EMAIL');

-- CreateEnum
CREATE TYPE "delivery_status" AS ENUM ('CLAIMED', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "project_status" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "request_status" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "priority" AS ENUM ('URGENT', 'NORMAL', 'LOW');

-- CreateEnum
CREATE TYPE "quote_exception" AS ENUM ('NONE', 'SOLE_SOURCE', 'QUOTES_UNAVAILABLE');

-- CreateEnum
CREATE TYPE "review_flag_type" AS ENUM ('POSSIBLE_SPLIT', 'POSSIBLE_DUPLICATE', 'POSSIBLE_RELATED');

-- CreateEnum
CREATE TYPE "review_flag_score" AS ENUM ('HIGH', 'MEDIUM');

-- CreateEnum
CREATE TYPE "review_flag_status" AS ENUM ('OPEN', 'NO_ISSUE', 'FOLLOW_UP');

-- CreateEnum
CREATE TYPE "supplier_status" AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REJECTED');

-- CreateTable
CREATE TABLE "approval_cycles" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "request_id" UUID NOT NULL,
    "cycle_no" INTEGER NOT NULL,
    "status" "cycle_status" NOT NULL DEFAULT 'ACTIVE',
    "policy_code" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "amount_snapshot" DECIMAL(14,2) NOT NULL,
    "request_version" INTEGER NOT NULL,
    "request_snapshot" JSONB NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "approval_cycles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_steps" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "cycle_id" UUID NOT NULL,
    "step_order" INTEGER NOT NULL,
    "required_authority" "authority" NOT NULL,
    "status" "step_status" NOT NULL DEFAULT 'WAITING',
    "decided_by" UUID,
    "acting_for_user_id" UUID,
    "delegation_id" UUID,
    "decision" "approval_decision",
    "comment" TEXT,
    "priority_decision" "priority",
    "budget_exception_ack" BOOLEAN,
    "blocked_reason" "blocked_reason",
    "assigned_at" TIMESTAMPTZ(3),
    "decided_at" TIMESTAMPTZ(3),

    CONSTRAINT "approval_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attachments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "request_id" UUID,
    "delegation_id" UUID,
    "legacy_request_id" UUID,
    "category" "attachment_category" NOT NULL,
    "original_name" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "detected_mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "validation_status" "attachment_validation_status" NOT NULL DEFAULT 'PENDING',
    "scan_status" "attachment_scan_status" NOT NULL DEFAULT 'NOT_SCANNED',
    "status" "attachment_status" NOT NULL DEFAULT 'ACTIVE',
    "replaced_by_id" UUID,
    "uploaded_by" UUID NOT NULL,
    "voided_by" UUID,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "seq" BIGSERIAL NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_user_id" UUID,
    "actor_type" "audit_actor_type" NOT NULL,
    "delegation_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT,
    "changes" JSONB,
    "correlation_id" TEXT NOT NULL,
    "prev_hash" CHAR(64),
    "hash" CHAR(64) NOT NULL,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "retention_reviews" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "eligible_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "retention_review_status" NOT NULL DEFAULT 'PENDING',
    "legal_hold" BOOLEAN NOT NULL DEFAULT false,
    "legal_hold_reason" TEXT,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retention_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "email" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "status" "user_status" NOT NULL DEFAULT 'INVITED',
    "password_hash" TEXT,
    "totp_secret_enc" TEXT,
    "mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "pseudonymized_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "role" "role" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "mfa_verified_at" TIMESTAMPTZ(3),
    "last_activity_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_reauth_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "one_time_tokens" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "purpose" "one_time_token_purpose" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "scope" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "one_time_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID,
    "email_attempted" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "reason" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_requests" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "type" "admin_request_type" NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "admin_request_status" NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "beneficiary_user_id" UUID,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "event_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "event_version" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "outbox_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "expires_at" TIMESTAMPTZ(3),
    "correlation_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delegations" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "delegator_id" UUID NOT NULL,
    "delegate_id" UUID NOT NULL,
    "authority" "authority" NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "max_amount" DECIMAL(14,2),
    "status" "delegation_status" NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "rejected_reason" TEXT,
    "notified_at" TIMESTAMPTZ(3),
    "ended_early_at" TIMESTAMPTZ(3),
    "ended_early_by" UUID,
    "ended_early_reason" TEXT,
    "document_attachment_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delegations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delegation_projects" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "delegation_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,

    CONSTRAINT "delegation_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_batches" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "source_file_name" TEXT NOT NULL,
    "source_sha256" CHAR(64) NOT NULL,
    "row_count" INTEGER NOT NULL,
    "total_amount" DECIMAL(14,2),
    "report" JSONB,
    "imported_by" UUID,
    "imported_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legacy_purchase_requests" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "import_batch_id" UUID NOT NULL,
    "source_row_no" INTEGER NOT NULL,
    "row_hash" CHAR(64) NOT NULL,
    "legacy_request_no" TEXT,
    "raw" JSONB NOT NULL,
    "original_amount_text" TEXT,
    "normalized_amount" DECIMAL(14,2),
    "normalization_note" TEXT,
    "project_id" UUID,
    "supplier_id" UUID,
    "flags" "legacy_flag"[] DEFAULT ARRAY[]::"legacy_flag"[],
    "verification_status" "legacy_verification_status" NOT NULL DEFAULT 'UNVERIFIED',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legacy_purchase_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legacy_review_notes" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "legacy_request_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "note" TEXT NOT NULL,
    "evidence_ref" JSONB,
    "excerpt" TEXT,
    "verification_status" "legacy_verification_status",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legacy_review_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "link" TEXT,
    "priority" "priority" NOT NULL DEFAULT 'NORMAL',
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_deliveries" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "delivery_key" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "channel" "delivery_channel" NOT NULL,
    "status" "delivery_status" NOT NULL DEFAULT 'CLAIMED',
    "provider_message_id" TEXT,
    "last_error" TEXT,
    "claimed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_clients" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_failures" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "workflow_name" TEXT NOT NULL,
    "execution_id" TEXT NOT NULL,
    "failed_node" TEXT,
    "error_message" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "acknowledged_by" UUID,
    "acknowledged_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_failures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "project_status" NOT NULL DEFAULT 'ACTIVE',
    "primary_pm_id" UUID,
    "backup_pm_id" UUID,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_members" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_requests" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "request_no" TEXT NOT NULL,
    "project_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "requester_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "supplier_snapshot" JSONB NOT NULL,
    "title" TEXT NOT NULL,
    "purpose" TEXT,
    "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "request_status" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "requested_priority" "priority" NOT NULL DEFAULT 'NORMAL',
    "priority" "priority" NOT NULL DEFAULT 'NORMAL',
    "urgency_reason" TEXT,
    "budget_exceeded" BOOLEAN,
    "budget_reason" TEXT,
    "quote_exception" "quote_exception" NOT NULL DEFAULT 'NONE',
    "quote_exception_reason" TEXT,
    "supersedes_request_id" UUID,
    "cancel_reason" TEXT,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_after_approval" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_request_items" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "request_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price" DECIMAL(14,2) NOT NULL,
    "line_total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "purchase_request_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_flags" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "type" "review_flag_type" NOT NULL,
    "request_id" UUID NOT NULL,
    "related_request_id" UUID NOT NULL,
    "indicators" JSONB NOT NULL,
    "score" "review_flag_score" NOT NULL,
    "status" "review_flag_status" NOT NULL DEFAULT 'OPEN',
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_flags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "cr_number" TEXT,
    "vat_number" TEXT,
    "contact" JSONB,
    "status" "supplier_status" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "status_reason" TEXT,
    "created_by" UUID NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "approval_cycles_request_id_cycle_no_key" ON "approval_cycles"("request_id", "cycle_no");

-- CreateIndex
CREATE INDEX "approval_steps_status_required_authority_idx" ON "approval_steps"("status", "required_authority");

-- CreateIndex
CREATE UNIQUE INDEX "approval_steps_cycle_id_step_order_key" ON "approval_steps"("cycle_id", "step_order");

-- CreateIndex
CREATE UNIQUE INDEX "attachments_storage_key_key" ON "attachments"("storage_key");

-- CreateIndex
CREATE UNIQUE INDEX "attachments_replaced_by_id_key" ON "attachments"("replaced_by_id");

-- CreateIndex
CREATE INDEX "attachments_request_id_category_status_idx" ON "attachments"("request_id", "category", "status");

-- CreateIndex
CREATE INDEX "attachments_delegation_id_idx" ON "attachments"("delegation_id");

-- CreateIndex
CREATE INDEX "attachments_legacy_request_id_idx" ON "attachments"("legacy_request_id");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_user_id_idx" ON "audit_logs"("actor_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "retention_reviews_entity_type_entity_id_key" ON "retention_reviews"("entity_type", "entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "user_roles_user_id_role_key" ON "user_roles"("user_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "one_time_tokens_token_hash_key" ON "one_time_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "one_time_tokens_user_id_purpose_idx" ON "one_time_tokens"("user_id", "purpose");

-- CreateIndex
CREATE INDEX "auth_events_user_id_occurred_at_idx" ON "auth_events"("user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "admin_requests_status_type_idx" ON "admin_requests"("status", "type");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_event_id_key" ON "outbox_events"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_idempotency_key_key" ON "outbox_events"("idempotency_key");

-- CreateIndex
CREATE INDEX "outbox_events_status_next_attempt_at_idx" ON "outbox_events"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "delegations_document_attachment_id_key" ON "delegations"("document_attachment_id");

-- CreateIndex
CREATE INDEX "delegations_delegate_id_authority_status_idx" ON "delegations"("delegate_id", "authority", "status");

-- CreateIndex
CREATE UNIQUE INDEX "delegation_projects_delegation_id_project_id_key" ON "delegation_projects"("delegation_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "import_batches_source_sha256_key" ON "import_batches"("source_sha256");

-- CreateIndex
CREATE UNIQUE INDEX "legacy_purchase_requests_row_hash_key" ON "legacy_purchase_requests"("row_hash");

-- CreateIndex
CREATE INDEX "legacy_purchase_requests_legacy_request_no_idx" ON "legacy_purchase_requests"("legacy_request_no");

-- CreateIndex
CREATE INDEX "legacy_review_notes_legacy_request_id_idx" ON "legacy_review_notes"("legacy_request_id");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_idx" ON "notifications"("user_id", "read_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_delivery_key_recipient_channel_key" ON "notification_deliveries"("delivery_key", "recipient", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "integration_clients_name_key" ON "integration_clients"("name");

-- CreateIndex
CREATE UNIQUE INDEX "integration_clients_key_hash_key" ON "integration_clients"("key_hash");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_failures_workflow_name_execution_id_key" ON "workflow_failures"("workflow_name", "execution_id");

-- CreateIndex
CREATE UNIQUE INDEX "departments_name_key" ON "departments"("name");

-- CreateIndex
CREATE UNIQUE INDEX "projects_code_key" ON "projects"("code");

-- CreateIndex
CREATE INDEX "project_members_user_id_idx" ON "project_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_members_project_id_user_id_key" ON "project_members"("project_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_requests_request_no_key" ON "purchase_requests"("request_no");

-- CreateIndex
CREATE INDEX "purchase_requests_project_id_status_idx" ON "purchase_requests"("project_id", "status");

-- CreateIndex
CREATE INDEX "purchase_requests_requester_id_status_idx" ON "purchase_requests"("requester_id", "status");

-- CreateIndex
CREATE INDEX "purchase_requests_supplier_id_created_at_idx" ON "purchase_requests"("supplier_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_request_items_request_id_line_no_key" ON "purchase_request_items"("request_id", "line_no");

-- CreateIndex
CREATE INDEX "review_flags_status_idx" ON "review_flags"("status");

-- CreateIndex
CREATE UNIQUE INDEX "review_flags_type_request_id_related_request_id_key" ON "review_flags"("type", "request_id", "related_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_vat_number_key" ON "suppliers"("vat_number");

-- CreateIndex
CREATE INDEX "suppliers_status_idx" ON "suppliers"("status");

-- AddForeignKey
ALTER TABLE "approval_cycles" ADD CONSTRAINT "approval_cycles_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "purchase_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "approval_cycles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_acting_for_user_id_fkey" FOREIGN KEY ("acting_for_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_delegation_id_fkey" FOREIGN KEY ("delegation_id") REFERENCES "delegations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "purchase_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_delegation_id_fkey" FOREIGN KEY ("delegation_id") REFERENCES "delegations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_legacy_request_id_fkey" FOREIGN KEY ("legacy_request_id") REFERENCES "legacy_purchase_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_replaced_by_id_fkey" FOREIGN KEY ("replaced_by_id") REFERENCES "attachments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "one_time_tokens" ADD CONSTRAINT "one_time_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_events" ADD CONSTRAINT "auth_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_requests" ADD CONSTRAINT "admin_requests_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_requests" ADD CONSTRAINT "admin_requests_beneficiary_user_id_fkey" FOREIGN KEY ("beneficiary_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_requests" ADD CONSTRAINT "admin_requests_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_delegator_id_fkey" FOREIGN KEY ("delegator_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_delegate_id_fkey" FOREIGN KEY ("delegate_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_ended_early_by_fkey" FOREIGN KEY ("ended_early_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_document_attachment_id_fkey" FOREIGN KEY ("document_attachment_id") REFERENCES "attachments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegation_projects" ADD CONSTRAINT "delegation_projects_delegation_id_fkey" FOREIGN KEY ("delegation_id") REFERENCES "delegations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegation_projects" ADD CONSTRAINT "delegation_projects_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_imported_by_fkey" FOREIGN KEY ("imported_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legacy_purchase_requests" ADD CONSTRAINT "legacy_purchase_requests_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legacy_purchase_requests" ADD CONSTRAINT "legacy_purchase_requests_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legacy_purchase_requests" ADD CONSTRAINT "legacy_purchase_requests_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legacy_review_notes" ADD CONSTRAINT "legacy_review_notes_legacy_request_id_fkey" FOREIGN KEY ("legacy_request_id") REFERENCES "legacy_purchase_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legacy_review_notes" ADD CONSTRAINT "legacy_review_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_failures" ADD CONSTRAINT "workflow_failures_acknowledged_by_fkey" FOREIGN KEY ("acknowledged_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_primary_pm_id_fkey" FOREIGN KEY ("primary_pm_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_backup_pm_id_fkey" FOREIGN KEY ("backup_pm_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_requester_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_supersedes_request_id_fkey" FOREIGN KEY ("supersedes_request_id") REFERENCES "purchase_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_request_items" ADD CONSTRAINT "purchase_request_items_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "purchase_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_flags" ADD CONSTRAINT "review_flags_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "purchase_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_flags" ADD CONSTRAINT "review_flags_related_request_id_fkey" FOREIGN KEY ("related_request_id") REFERENCES "purchase_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_flags" ADD CONSTRAINT "review_flags_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================================
-- Naqsh F1: database guarantees that the Prisma schema cannot express.
-- Spec: §11.3 (ND-25), §15.2, §15.3, §20.1, T-06. Hand-written; keep below the generated DDL.
-- Prisma Migrate ignores CHECK constraints, triggers, sequences and grants, so the
-- schema/migration drift check (apps/api/prisma/__tests__) stays empty.
-- =====================================================================================

-- 1. Request numbers PR-YYYY-NNNNN (ND-30): NNNNN comes from this sequence, reserved when the
--    draft is created (B1) and never changed.
CREATE SEQUENCE "purchase_request_no_seq" AS integer MINVALUE 1 MAXVALUE 99999 NO CYCLE;

-- 2. One ACTIVE approval cycle per request (§15.2) and one PENDING step per cycle (sequential chain).
CREATE UNIQUE INDEX "approval_cycles_one_active_per_request" ON "approval_cycles" ("request_id") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "approval_steps_one_pending_per_cycle" ON "approval_steps" ("cycle_id") WHERE "status" = 'PENDING';

-- 3. The signed delegation document is mandatory (§7.5): NOT NULL plus a deferrable FK, so the
--    delegation and its DELEGATION_DOC attachment are inserted in one transaction.
ALTER TABLE "delegations" ALTER CONSTRAINT "delegations_document_attachment_id_fkey" DEFERRABLE INITIALLY DEFERRED;

-- 4. CHECK constraints (§15.2). Text "required" means not NULL and not blank.
ALTER TABLE "users"
  ADD CONSTRAINT "users_email_lowercase_chk" CHECK ("email" = lower("email") AND btrim("email") <> '');

ALTER TABLE "one_time_tokens"
  ADD CONSTRAINT "one_time_tokens_attempts_chk" CHECK ("attempts" >= 0);

ALTER TABLE "admin_requests"
  ADD CONSTRAINT "admin_requests_decider_not_requester_chk" CHECK ("decided_by" IS NULL OR "decided_by" <> "requested_by"),
  ADD CONSTRAINT "admin_requests_decider_not_beneficiary_chk" CHECK ("decided_by" IS NULL OR "beneficiary_user_id" IS NULL OR "decided_by" <> "beneficiary_user_id"),
  ADD CONSTRAINT "admin_requests_decision_chk" CHECK (("status" = 'PENDING') = ("decided_by" IS NULL AND "decided_at" IS NULL));

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_attempts_chk" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "outbox_events_event_version_chk" CHECK ("event_version" >= 1);

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_distinct_pms_chk" CHECK ("primary_pm_id" IS NULL OR "backup_pm_id" IS NULL OR "primary_pm_id" <> "backup_pm_id"),
  ADD CONSTRAINT "projects_archived_at_chk" CHECK (("status" = 'ARCHIVED') = ("archived_at" IS NOT NULL));

ALTER TABLE "suppliers"
  ADD CONSTRAINT "suppliers_status_reason_chk" CHECK ("status" NOT IN ('SUSPENDED', 'REJECTED') OR nullif(btrim("status_reason"), '') IS NOT NULL),
  ADD CONSTRAINT "suppliers_active_is_approved_chk" CHECK ("status" <> 'ACTIVE' OR ("approved_by" IS NOT NULL AND "approved_at" IS NOT NULL));

ALTER TABLE "purchase_requests"
  ADD CONSTRAINT "purchase_requests_request_no_format_chk" CHECK ("request_no" ~ '^PR-[0-9]{4}-[0-9]{5}$'),
  ADD CONSTRAINT "purchase_requests_total_amount_chk" CHECK ("total_amount" >= 0),
  ADD CONSTRAINT "purchase_requests_version_chk" CHECK ("version" >= 1),
  ADD CONSTRAINT "purchase_requests_urgency_reason_chk" CHECK ("requested_priority" <> 'URGENT' OR nullif(btrim("urgency_reason"), '') IS NOT NULL),
  ADD CONSTRAINT "purchase_requests_budget_reason_chk" CHECK ("budget_exceeded" IS NOT TRUE OR nullif(btrim("budget_reason"), '') IS NOT NULL),
  ADD CONSTRAINT "purchase_requests_quote_exception_reason_chk" CHECK ("quote_exception" = 'NONE' OR nullif(btrim("quote_exception_reason"), '') IS NOT NULL),
  ADD CONSTRAINT "purchase_requests_cancellation_chk" CHECK ("status" <> 'CANCELLED' OR (nullif(btrim("cancel_reason"), '') IS NOT NULL AND "cancelled_by" IS NOT NULL AND "cancelled_at" IS NOT NULL)),
  ADD CONSTRAINT "purchase_requests_cancelled_after_approval_chk" CHECK (NOT "cancelled_after_approval" OR "status" = 'CANCELLED'),
  ADD CONSTRAINT "purchase_requests_not_self_superseding_chk" CHECK ("supersedes_request_id" IS NULL OR "supersedes_request_id" <> "id");

ALTER TABLE "purchase_request_items"
  ADD CONSTRAINT "purchase_request_items_line_no_chk" CHECK ("line_no" >= 1),
  ADD CONSTRAINT "purchase_request_items_quantity_chk" CHECK ("quantity" > 0),
  ADD CONSTRAINT "purchase_request_items_unit_price_chk" CHECK ("unit_price" >= 0),
  ADD CONSTRAINT "purchase_request_items_line_total_chk" CHECK ("line_total" >= 0);

ALTER TABLE "review_flags"
  ADD CONSTRAINT "review_flags_distinct_requests_chk" CHECK ("request_id" <> "related_request_id"),
  ADD CONSTRAINT "review_flags_review_chk" CHECK (("status" = 'OPEN') = ("reviewed_by" IS NULL AND "reviewed_at" IS NULL));

ALTER TABLE "approval_cycles"
  ADD CONSTRAINT "approval_cycles_cycle_no_chk" CHECK ("cycle_no" >= 1),
  ADD CONSTRAINT "approval_cycles_request_version_chk" CHECK ("request_version" >= 1),
  ADD CONSTRAINT "approval_cycles_amount_snapshot_chk" CHECK ("amount_snapshot" >= 0),
  ADD CONSTRAINT "approval_cycles_closed_at_chk" CHECK (("status" = 'ACTIVE') = ("closed_at" IS NULL));

-- No constraint stops the same person from deciding several steps (D-21). Self-approval is
-- prevented in the approvals service (it needs the request's requester, §15.3).
ALTER TABLE "approval_steps"
  ADD CONSTRAINT "approval_steps_step_order_chk" CHECK ("step_order" >= 1),
  ADD CONSTRAINT "approval_steps_rejection_comment_chk" CHECK ("decision" IS DISTINCT FROM 'REJECTED' OR nullif(btrim("comment"), '') IS NOT NULL),
  ADD CONSTRAINT "approval_steps_decision_fields_chk" CHECK (("decision" IS NULL) = ("decided_by" IS NULL) AND ("decision" IS NULL) = ("decided_at" IS NULL)),
  ADD CONSTRAINT "approval_steps_decision_matches_status_chk" CHECK (("status" IN ('APPROVED', 'REJECTED')) = ("decision" IS NOT NULL) AND ("decision" IS NULL OR "decision"::text = "status"::text)),
  ADD CONSTRAINT "approval_steps_delegation_acting_for_chk" CHECK ("delegation_id" IS NULL OR "acting_for_user_id" IS NOT NULL),
  ADD CONSTRAINT "approval_steps_acting_for_not_self_chk" CHECK ("acting_for_user_id" IS NULL OR "acting_for_user_id" <> "decided_by");

ALTER TABLE "delegations"
  ADD CONSTRAINT "delegations_distinct_parties_chk" CHECK ("delegator_id" <> "delegate_id"),
  ADD CONSTRAINT "delegations_period_chk" CHECK ("ends_at" > "starts_at"),
  ADD CONSTRAINT "delegations_approver_not_delegate_chk" CHECK ("approved_by" IS NULL OR "approved_by" <> "delegate_id"),
  ADD CONSTRAINT "delegations_max_amount_chk" CHECK ("max_amount" IS NULL OR "max_amount" > 0),
  ADD CONSTRAINT "delegations_approval_fields_chk" CHECK ("status" NOT IN ('APPROVED', 'ENDED_EARLY') OR ("approved_by" IS NOT NULL AND "approved_at" IS NOT NULL)),
  ADD CONSTRAINT "delegations_rejection_reason_chk" CHECK ("status" <> 'REJECTED' OR nullif(btrim("rejected_reason"), '') IS NOT NULL),
  ADD CONSTRAINT "delegations_ended_early_chk" CHECK (("status" = 'ENDED_EARLY') = ("ended_early_at" IS NOT NULL AND "ended_early_by" IS NOT NULL AND nullif(btrim("ended_early_reason"), '') IS NOT NULL));

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_single_owner_chk" CHECK (num_nonnulls("request_id", "delegation_id", "legacy_request_id") = 1),
  ADD CONSTRAINT "attachments_size_chk" CHECK ("size_bytes" > 0 AND "size_bytes" <= 5242880),
  ADD CONSTRAINT "attachments_sha256_chk" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "attachments_delegation_doc_owner_chk" CHECK (("category" = 'DELEGATION_DOC') = ("delegation_id" IS NOT NULL)),
  ADD CONSTRAINT "attachments_legacy_evidence_owner_chk" CHECK (("category" = 'LEGACY_EVIDENCE') = ("legacy_request_id" IS NOT NULL)),
  ADD CONSTRAINT "attachments_replaced_chk" CHECK (("status" = 'REPLACED') = ("replaced_by_id" IS NOT NULL) AND ("replaced_by_id" IS NULL OR "replaced_by_id" <> "id")),
  ADD CONSTRAINT "attachments_voided_chk" CHECK (("status" = 'VOIDED') = ("voided_by" IS NOT NULL AND "voided_at" IS NOT NULL AND nullif(btrim("void_reason"), '') IS NOT NULL));

ALTER TABLE "audit_logs"
  ADD CONSTRAINT "audit_logs_hash_chk" CHECK ("hash" ~ '^[0-9a-f]{64}$' AND ("prev_hash" IS NULL OR "prev_hash" ~ '^[0-9a-f]{64}$')),
  ADD CONSTRAINT "audit_logs_actor_chk" CHECK ("actor_type" NOT IN ('PRINCIPAL', 'DELEGATE') OR "actor_user_id" IS NOT NULL),
  ADD CONSTRAINT "audit_logs_delegate_chk" CHECK ("actor_type" <> 'DELEGATE' OR "delegation_id" IS NOT NULL);

ALTER TABLE "retention_reviews"
  ADD CONSTRAINT "retention_reviews_legal_hold_reason_chk" CHECK (NOT "legal_hold" OR nullif(btrim("legal_hold_reason"), '') IS NOT NULL),
  ADD CONSTRAINT "retention_reviews_review_chk" CHECK (("status" = 'REVIEWED') = ("reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL));

ALTER TABLE "notification_deliveries"
  ADD CONSTRAINT "notification_deliveries_completion_chk" CHECK (("status" = 'CLAIMED') = ("completed_at" IS NULL));

ALTER TABLE "workflow_failures"
  ADD CONSTRAINT "workflow_failures_ack_chk" CHECK (("acknowledged_by" IS NULL) = ("acknowledged_at" IS NULL));

ALTER TABLE "import_batches"
  ADD CONSTRAINT "import_batches_row_count_chk" CHECK ("row_count" >= 0),
  ADD CONSTRAINT "import_batches_sha256_chk" CHECK ("source_sha256" ~ '^[0-9a-f]{64}$');

ALTER TABLE "legacy_purchase_requests"
  ADD CONSTRAINT "legacy_purchase_requests_source_row_no_chk" CHECK ("source_row_no" >= 1),
  ADD CONSTRAINT "legacy_purchase_requests_row_hash_chk" CHECK ("row_hash" ~ '^[0-9a-f]{64}$');

-- 5. A request never moves to another project or department (D-08, D-09): cancel and create a new one.
CREATE FUNCTION "naqsh_reject_request_scope_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'purchase_requests.project_id and department_id are immutable'
    USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER "purchase_requests_scope_immutable"
  BEFORE UPDATE OF "project_id", "department_id" ON "purchase_requests"
  FOR EACH ROW
  WHEN (OLD."project_id" IS DISTINCT FROM NEW."project_id" OR OLD."department_id" IS DISTINCT FROM NEW."department_id")
  EXECUTE FUNCTION "naqsh_reject_request_scope_change"();

-- 6. audit_logs is append-only for everyone (§11.3 layer 2): UPDATE, DELETE and TRUNCATE are
--    rejected even for the table owner, unless someone with ownership disables the trigger.
CREATE FUNCTION "naqsh_reject_audit_log_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "audit_logs_no_update_delete"
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "naqsh_reject_audit_log_change"();

CREATE TRIGGER "audit_logs_no_truncate"
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "naqsh_reject_audit_log_change"();

-- 7. Database roles (T-06, §18.1). Migrations run as the database owner ("migrator").
--    The API connects as a LOGIN role that is a member of the NOLOGIN group role "naqsh_app"
--    (created out of band per environment, never with a password in this repository).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'naqsh_app') THEN
    CREATE ROLE "naqsh_app" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO "naqsh_app"', current_database());
END
$$;

GRANT USAGE ON SCHEMA "public" TO "naqsh_app";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "naqsh_app";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO "naqsh_app";

-- §11.3 layer 1: INSERT and SELECT only on audit_logs.
REVOKE UPDATE, DELETE, TRUNCATE ON "audit_logs" FROM "naqsh_app";
-- §20.1: historical tables are read-only; review notes are added, never edited.
REVOKE UPDATE, DELETE, TRUNCATE ON "import_batches", "legacy_purchase_requests", "legacy_review_notes" FROM "naqsh_app";

-- Prisma's bookkeeping table is not the application's business.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE "public"."_prisma_migrations" FROM "naqsh_app";
  END IF;
END
$$;
-- Later migrations grant explicitly on every table they add (no default privileges): a missing
-- grant fails loudly in tests instead of silently widening access.
