#!/bin/sh
# Development only: empties the local databases of this project and applies all migrations again.
set -eu
cd "$(dirname "$0")/.."
for name in invizocrm invizocrm_test; do
  docker compose exec -T db psql -q -U invizo -d postgres \
    -c "DROP DATABASE IF EXISTS $name WITH (FORCE)" -c "CREATE DATABASE $name"
done
npx prisma migrate deploy
npx prisma generate
