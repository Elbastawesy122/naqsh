-- =====================================================================================
-- Naqsh migration 0008: approval policy FIN-POL-007 v2.1 (owner-approved change, 2026-11-19).
--   * Finance threshold 7,500 SAR (was 10,000) and a new joint executive tier from 300,000 SAR:
--     the CEO AND the Deputy CEO must both approve, as two independent steps.
--   * New authority value DEPUTY_CEO (the Deputy CEO's own step in the joint stage).
--   * approval_steps.stage: steps of the same stage run in parallel (CEO + DEPUTY_CEO); every
--     existing step gets stage = step_order, so every existing cycle keeps its sequential behaviour.
--   * The "one PENDING step per cycle" index (sequential chains only) is replaced by "each authority
--     at most once per cycle", which also guards the OD-1 add-only rule against duplicate steps.
-- Additive for data: no existing row changes meaning. Cycles opened under v2.0 keep v2.0 (§7.1).
-- Privileges: the new column inherits the table grants.
-- =====================================================================================

ALTER TYPE "authority" ADD VALUE 'DEPUTY_CEO';

ALTER TABLE "approval_steps" ADD COLUMN "stage" INTEGER;

-- Backfill: closed cycles are frozen by the 0007 trigger; it is paused for this one statement only,
-- inside this migration's transaction, and re-enabled immediately.
ALTER TABLE "approval_steps" DISABLE TRIGGER "approval_steps_frozen_when_closed";
UPDATE "approval_steps" SET "stage" = "step_order";
ALTER TABLE "approval_steps" ENABLE TRIGGER "approval_steps_frozen_when_closed";

ALTER TABLE "approval_steps" ALTER COLUMN "stage" SET NOT NULL;
ALTER TABLE "approval_steps"
  ADD CONSTRAINT "approval_steps_stage_positive_chk" CHECK ("stage" >= 1);

-- CreateIndex
CREATE UNIQUE INDEX "approval_steps_cycle_id_required_authority_key" ON "approval_steps"("cycle_id", "required_authority");

DROP INDEX "approval_steps_one_pending_per_cycle";
