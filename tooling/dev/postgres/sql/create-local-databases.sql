-- Naqsh local development databases (owned by F0).
-- Used by BOTH Docker Compose (CI) and native PostgreSQL on Windows, so local and CI stay identical.
--
-- Creates:
--   * the application database (empty; the schema arrives in F1),
--   * a separate n8n database owned by a dedicated n8n role with NO access to the
--     application database (spec §12.1).
--
-- It doesn't create application roles (migrator/app): those belong to F1/I4.
--
-- Required psql variables: app_db, n8n_db, n8n_user, n8n_password
-- Idempotent: safe to run more than once.

\set ON_ERROR_STOP on

SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE', :'n8n_user', :'n8n_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'n8n_user')
\gexec

SELECT format('CREATE DATABASE %I', :'app_db')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'app_db')
\gexec

SELECT format('CREATE DATABASE %I OWNER %I', :'n8n_db', :'n8n_user')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'n8n_db')
\gexec

-- Nobody connects by default; the n8n role reaches only its own database (as owner).
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'app_db')
\gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'n8n_db')
\gexec
