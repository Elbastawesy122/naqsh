-- =====================================================================================
-- Naqsh N1, migration 0005: start of the current retry window of an outbox event (§12.7, D-48).
-- The sender marks an event DEAD once now - coalesce(retry_since, created_at) reaches
-- CFG-11.max_event_age_hours. An Admin resend of a DEAD event sets retry_since = now, so the
-- event gets a fresh window without rewriting created_at (which stays the business fact).
-- Additive and nullable: no data change, safe on a database that already holds events.
-- Privileges: 0001 grants naqsh_app SELECT/INSERT/UPDATE on every table; a new column inherits.
-- =====================================================================================
ALTER TABLE "outbox_events" ADD COLUMN "retry_since" TIMESTAMPTZ(3);
