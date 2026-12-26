#!/bin/sh
# For compose.coolify-demo.yaml: makes the keys of a demo once and lays out the files the other containers need, so that
# nobody has to enter a password and nothing has to be mounted from the source folder.
set -eu
umask 022
mkdir -p /setup
rm -rf /setup/docker
cp -r /app/docker /setup/docker
[ -s /setup/env ] && exit 0
random() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
owner=$(random 16) app=$(random 16) system=$(random 16)
cat > /setup/env.new <<ENV
POSTGRES_PASSWORD=$owner
DB_APP_PASSWORD=$app
DB_SYSTEM_PASSWORD=$system
DATABASE_URL=postgresql://invizo_app:$app@db:5432/invizocrm
DATABASE_SYSTEM_URL=postgresql://invizo_system:$system@db:5432/invizocrm
DATABASE_OWNER_URL=postgresql://invizo:$owner@db:5432/invizocrm
STORAGE_ACCESS_KEY=$(random 10)
STORAGE_SECRET_KEY=$(random 24)
APP_SECRET=$(random 32)
ENCRYPTION_KEY=$(random 32)
ENV
mv /setup/env.new /setup/env
echo "Made the keys of this demo."
