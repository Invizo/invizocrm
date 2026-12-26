#!/bin/sh
# The owner changes the schema. invizo_app is held to one workspace by row-level security. invizo_system may
# read across workspaces, for sign-in, the worker and public addresses. Migrations grant their table rights.
set -eu
psql -v ON_ERROR_STOP=1 -v app_pw="$DB_APP_PASSWORD" -v sys_pw="$DB_SYSTEM_PASSWORD" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
CREATE ROLE invizo_app LOGIN PASSWORD :'app_pw' NOBYPASSRLS;
CREATE ROLE invizo_system LOGIN PASSWORD :'sys_pw' BYPASSRLS;
SQL
