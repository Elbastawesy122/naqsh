#!/usr/bin/env bash
# Docker Compose only: runs once, on first start of an empty postgres volume.
# Native Windows uses the same SQL through `pnpm dev:postgres setup`.
set -euo pipefail

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -v app_db="$POSTGRES_DB" \
  -v n8n_db="$N8N_DB" \
  -v n8n_user="$N8N_DB_USER" \
  -v n8n_password="$N8N_DB_PASSWORD" \
  -f /naqsh-sql/create-local-databases.sql
