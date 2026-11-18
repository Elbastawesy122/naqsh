-- =====================================================================================
-- Naqsh AI1, migration 0006: AI support tables (§13.2, §15.2, ND-16, ND-18, CFG-14).
-- Additive only: three new tables and their enums; no existing table or row changes.
--
--   ai_settings     one row per capability, seeded DISABLED with zero caps and no cost cap
--   ai_runs         one row per run: numbers only (no document text, prompt or model output)
--   ai_suggestions  schema-valid model output kept as a suggestion for a person to decide on
--
-- Privileges: later migrations grant explicitly (0001). The app role gets no DELETE on any AI
-- table and no INSERT on ai_settings (the four rows below are the only ones).
-- =====================================================================================
-- CreateEnum
CREATE TYPE "ai_capability" AS ENUM ('DOC', 'REVIEW', 'ASSIST', 'INSIGHT');

-- CreateEnum
CREATE TYPE "ai_run_status" AS ENUM ('STARTED', 'SUCCEEDED', 'FAILED', 'OUTPUT_REJECTED');

-- CreateEnum
CREATE TYPE "ai_suggestion_status" AS ENUM ('PENDING_REVIEW', 'ACCEPTED', 'DISMISSED');

-- CreateTable
CREATE TABLE "ai_settings" (
    "capability" "ai_capability" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "daily_run_cap" INTEGER NOT NULL DEFAULT 0,
    "monthly_run_cap" INTEGER NOT NULL DEFAULT 0,
    "monthly_cost_cap_usd" DECIMAL(12,4),
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_settings_pkey" PRIMARY KEY ("capability")
);

-- CreateTable
CREATE TABLE "ai_runs" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "capability" "ai_capability" NOT NULL,
    "workflow" TEXT NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" "ai_run_status" NOT NULL DEFAULT 'STARTED',
    "duration_ms" INTEGER,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "cost_usd" DECIMAL(12,4),
    "error_code" TEXT,
    "correlation_id" TEXT,
    "requested_by" UUID,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_suggestions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "run_id" UUID NOT NULL,
    "capability" "ai_capability" NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "ai_suggestion_status" NOT NULL DEFAULT 'PENDING_REVIEW',
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_runs_capability_started_at_idx" ON "ai_runs"("capability", "started_at");

-- CreateIndex
CREATE INDEX "ai_suggestions_subject_type_subject_id_idx" ON "ai_suggestions"("subject_type", "subject_id");

-- AddForeignKey
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "ai_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written: value checks the Prisma schema can't express.
ALTER TABLE "ai_settings"
  ADD CONSTRAINT "ai_settings_caps_non_negative"
    CHECK ("daily_run_cap" >= 0 AND "monthly_run_cap" >= 0),
  ADD CONSTRAINT "ai_settings_cost_cap_non_negative"
    CHECK ("monthly_cost_cap_usd" IS NULL OR "monthly_cost_cap_usd" >= 0),
  -- CFG-14 / EX-18: a capability can't be on without an owner-approved cost cap.
  ADD CONSTRAINT "ai_settings_enabled_needs_cost_cap"
    CHECK (NOT "enabled" OR "monthly_cost_cap_usd" IS NOT NULL);
ALTER TABLE "ai_runs"
  ADD CONSTRAINT "ai_runs_numbers_non_negative"
    CHECK (coalesce("duration_ms", 0) >= 0 AND coalesce("input_tokens", 0) >= 0
       AND coalesce("output_tokens", 0) >= 0 AND coalesce("cost_usd", 0) >= 0),
  ADD CONSTRAINT "ai_runs_finished_when_final"
    CHECK (("status" = 'STARTED') = ("finished_at" IS NULL));
ALTER TABLE "ai_suggestions"
  ADD CONSTRAINT "ai_suggestions_decision_complete"
    CHECK (("status" = 'PENDING_REVIEW') = ("decided_at" IS NULL)
       AND ("decided_at" IS NULL) = ("decided_by" IS NULL));

-- CFG-14: every capability off by default.
INSERT INTO "ai_settings" ("capability") VALUES ('DOC'), ('REVIEW'), ('ASSIST'), ('INSIGHT');

GRANT SELECT, UPDATE ON "ai_settings" TO "naqsh_app";
GRANT SELECT, INSERT, UPDATE ON "ai_runs", "ai_suggestions" TO "naqsh_app";
