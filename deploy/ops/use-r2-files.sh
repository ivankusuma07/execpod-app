#!/bin/sh
# Points the API at the R2 bucket for job files: copies the endpoint and the files key (never the backup key)
# from ops/r2.env into .env and restarts the API. "use-r2-files.sh off" goes back to the local s3 service.
# Copy the files across first; see deploy/README.md.
set -eu
umask 077
# The stack is the folder this script is installed in: /opt/execpod (testnet) or /opt/execpod-mainnet.
APP=$(cd "$(dirname "$0")/.." && pwd)
STACK=$(basename "$APP")
cd "$APP"
new=.env.new
trap 'rm -f "$new"' EXIT
grep -vE '^R2_(ENDPOINT|REGION|FILES_ACCESS_KEY_ID|FILES_SECRET_ACCESS_KEY)=' .env >"$new"
if [ "${1:-on}" != off ]; then
  for k in R2_ENDPOINT R2_FILES_ACCESS_KEY_ID R2_FILES_SECRET_ACCESS_KEY; do
    grep "^$k=." ops/r2.env >>"$new" || { echo "$k is missing in ops/r2.env"; exit 1; }
  done
  echo R2_REGION=auto >>"$new"
fi
cp -p .env .env.prev
cat "$new" >.env
# The same compose files the API is running with (mainnet is not on the edge network before launch).
files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$STACK-api-1" | tr ',' ':')
COMPOSE_FILE=$files docker compose --env-file .env up -d --no-deps --wait api
echo "API restarted; job files are in $(docker exec "$STACK-api-1" printenv S3_ENDPOINT)"
