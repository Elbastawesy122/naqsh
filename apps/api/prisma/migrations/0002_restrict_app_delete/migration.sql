-- =====================================================================================
-- Naqsh F1, migration 0002: the application role may not delete records the spec keeps forever.
-- Additive; does not touch 0001_init. Safe on a clean database (runs after 0001) and on a
-- database where 0001 is already applied: REVOKE of a privilege that is not held is a no-op.
-- Owner decision record: docs/domain-contracts.md §5 (finding A of the F1 review).
--
-- Only DELETE is revoked. SELECT, INSERT and UPDATE stay as granted by 0001. The table owner
-- (migrator) keeps every privilege. Nothing is granted here.
-- =====================================================================================

-- Records with an explicit "never deleted" or "never edited after closing" rule in the spec:
--   users                 ND-26 / §20.4: personal data is pseudonymized, the row and id stay
--   projects              §9.2, D-25: archive only, no permanent deletion
--   suppliers             §9.1: no deletion, only suspension or rejection
--   purchase_requests     §6.1, D-07: CANCELLED is final; approval history stays (§15.3)
--   approval_cycles       §7.1, D-06: never edited or deleted after closing
--   approval_steps        §7.1, §15.3: decisions are the approval record
--   attachments           §10.4, D-34: void or replace only, the original stays
--   delegations           §7.5, D-17, D-20: approved, rejected or ended early, never removed
--   delegation_projects   §7.5: the scope of a delegation is part of its record
--   admin_requests        §4.3, D-36, ND-10: maker-checker decision record
--   review_flags          §5.4, D-13: closed with a recorded decision, never removed
-- (audit_logs and the legacy tables already have no DELETE since 0001.)
REVOKE DELETE ON TABLE
  "users",
  "projects",
  "suppliers",
  "purchase_requests",
  "approval_cycles",
  "approval_steps",
  "attachments",
  "delegations",
  "delegation_projects",
  "admin_requests",
  "review_flags"
FROM "naqsh_app";

-- purchase_request_items keeps DELETE: removing a line while editing a DRAFT or REJECTED request
-- is a legitimate edit (§6.2). Once the request is submitted, approved or cancelled its items are
-- frozen (D-03, D-04, D-07), so deletion is refused for everyone in those states.
CREATE FUNCTION "naqsh_reject_locked_item_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "purchase_requests"
    WHERE "id" = OLD."request_id" AND "status" NOT IN ('DRAFT', 'REJECTED')
  ) THEN
    RAISE EXCEPTION 'purchase_request_items can only be deleted while the request is DRAFT or REJECTED'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER "purchase_request_items_delete_only_editable"
  BEFORE DELETE ON "purchase_request_items"
  FOR EACH ROW EXECUTE FUNCTION "naqsh_reject_locked_item_delete"();
