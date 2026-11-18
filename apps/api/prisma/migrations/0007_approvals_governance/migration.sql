-- =====================================================================================
-- Naqsh C1 + OD-1 / OD-5 / OD-6 (owner decisions approved 2026-11-18), migration 0007.
-- Additive only. No existing row changes meaning; safe on a database with live data:
--   * approval_steps: budget_flag_correction (nullable) and added_by_correction (default false)
--     for the OD-1 rule "a PM budget-flag correction may ADD Finance/CEO steps, never remove one";
--   * admin_request_type: new value ROLE_REVOCATION (OD-5, maker-checker like ROLE_GRANT);
--   * retention_reviews: who placed the legal hold and Senior Management's disposal decision (OD-6);
--   * §7.1 / review finding B: a closed approval cycle and its steps can no longer be changed
--     (trigger), for every role including the table owner.
-- Privileges: the new columns inherit the existing table grants (SELECT, INSERT, UPDATE).
-- =====================================================================================

CREATE TYPE "disposal_decision" AS ENUM ('APPROVED', 'REJECTED');

ALTER TYPE "admin_request_type" ADD VALUE 'ROLE_REVOCATION';

ALTER TABLE "approval_steps" ADD COLUMN "added_by_correction" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "budget_flag_correction" BOOLEAN;

ALTER TABLE "retention_reviews" ADD COLUMN "disposal_decided_at" TIMESTAMPTZ(3),
ADD COLUMN "disposal_decided_by" UUID,
ADD COLUMN "disposal_decision" "disposal_decision",
ADD COLUMN "disposal_decision_reason" TEXT,
ADD COLUMN "legal_hold_set_at" TIMESTAMPTZ(3),
ADD COLUMN "legal_hold_set_by" UUID;

ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_legal_hold_set_by_fkey" FOREIGN KEY ("legal_hold_set_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_disposal_decided_by_fkey" FOREIGN KEY ("disposal_decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written checks.
ALTER TABLE "retention_reviews"
  -- OD-6: a disposal decision exists only for a record the Auditor reviewed, with who/when/why.
  ADD CONSTRAINT "retention_reviews_disposal_decision_chk" CHECK (
    ("disposal_decision" IS NULL) = ("disposal_decided_by" IS NULL)
    AND ("disposal_decision" IS NULL) = ("disposal_decided_at" IS NULL)
    AND ("disposal_decision" IS NULL OR (
      "status" = 'REVIEWED' AND nullif(btrim("disposal_decision_reason"), '') IS NOT NULL))),
  -- OD-6: a record on active legal hold can never carry an approved disposal.
  ADD CONSTRAINT "retention_reviews_hold_blocks_disposal_chk" CHECK (
    NOT ("legal_hold" AND "disposal_decision" = 'APPROVED')),
  ADD CONSTRAINT "retention_reviews_hold_setter_chk" CHECK (
    NOT "legal_hold" OR ("legal_hold_set_by" IS NOT NULL AND "legal_hold_set_at" IS NOT NULL));

ALTER TABLE "approval_steps"
  -- OD-1: only an approved PM step carries a correction.
  ADD CONSTRAINT "approval_steps_budget_correction_chk" CHECK (
    "budget_flag_correction" IS NULL
    OR ("required_authority" = 'PM' AND "decision" = 'APPROVED')),
  -- OD-1: a step added by a correction is a FINANCE or CEO step.
  ADD CONSTRAINT "approval_steps_added_by_correction_chk" CHECK (
    NOT "added_by_correction" OR "required_authority" IN ('FINANCE', 'CEO'));

-- §7.1: a closed cycle (APPROVED, REJECTED, WITHDRAWN, CANCELLED) and its steps are frozen.
CREATE FUNCTION "approval_cycle_frozen_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'approval cycle % is closed and cannot be changed', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "approval_cycles_frozen_when_closed"
  BEFORE UPDATE ON "approval_cycles"
  FOR EACH ROW EXECUTE FUNCTION "approval_cycle_frozen_guard"();

CREATE FUNCTION "approval_step_frozen_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cycle_status "cycle_status";
BEGIN
  SELECT "status" INTO cycle_status FROM "approval_cycles" WHERE "id" = NEW."cycle_id";
  IF cycle_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'steps of closed approval cycle % cannot be changed', NEW."cycle_id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "approval_steps_frozen_when_closed"
  BEFORE INSERT OR UPDATE ON "approval_steps"
  FOR EACH ROW EXECUTE FUNCTION "approval_step_frozen_guard"();
