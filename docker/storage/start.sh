#!/bin/sh
# Starts file storage with one access key. Anyone may read the public bucket, nobody else the private one.
set -eu
umask 077
cat > /tmp/s3.json <<JSON
{
  "identities": [
    {
      "name": "invizo",
      "credentials": [{ "accessKey": "$STORAGE_ACCESS_KEY", "secretKey": "$STORAGE_SECRET_KEY" }],
      "actions": ["Admin", "Read", "Write", "List", "Tagging"]
    },
    { "name": "anonymous", "actions": ["Read:invizo-public"] }
  ]
}
JSON
# Uploads are refused when the disk has less than STORAGE_MIN_FREE left: a percentage, or a size such as 100MiB.
# Files are kept in volumes of up to 1 GB that grow as needed. Each bucket starts with one, not seven.
export WEED_MASTER_VOLUME_GROWTH_COPY_1=1
exec weed server -dir=/data -ip.bind=0.0.0.0 -s3 -s3.config=/tmp/s3.json -s3.port=8333 \
  -master.volumeSizeLimitMB=1024 -volume.max="${STORAGE_MAX_GB:-200}" \
  -volume.minFreeSpace="${STORAGE_MIN_FREE:-1}"
