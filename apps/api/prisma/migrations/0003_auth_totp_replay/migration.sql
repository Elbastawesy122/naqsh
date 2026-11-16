-- =====================================================================================
-- Naqsh F3, migration 0003: TOTP replay protection (§14.2, D-39).
-- Additive and nullable: no rewrite of existing rows, no data change, safe to apply online.
--
-- users.totp_last_counter holds the RFC 6238 time-step of the last accepted authenticator code,
-- so the same code (or an older one inside the ±30 s window) can't be used twice.
-- The table-level grants of 0001 (SELECT, INSERT, UPDATE for naqsh_app) cover the new column.
-- =====================================================================================
ALTER TABLE "users" ADD COLUMN "totp_last_counter" BIGINT;
