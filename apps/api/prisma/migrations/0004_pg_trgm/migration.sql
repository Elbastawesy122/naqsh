-- =====================================================================================
-- Naqsh B1, migration 0004: enable pg_trgm for the "possibly related" review indicator
-- (§5.4, ND-05, CFG-08: item-description similarity >= 0.6).
-- T-16 verified pg_trgm 1.6 is available on the Railway PostgreSQL 18.6 instance (R0, readiness
-- §4.4) and assigned enabling it to the phase that needs it. pg_trgm is a trusted extension, so a
-- role with CREATE on the database (the migrator) can install it. Idempotent; no data change.
-- =====================================================================================
CREATE EXTENSION IF NOT EXISTS pg_trgm;
