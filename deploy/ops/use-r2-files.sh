#!/bin/sh
# Points the API at the R2 bucket for job files: copies the endpoint and the files key (never the backup key)
# from ops/r2.env into .env and restarts the API. "use-r2-files.sh off" goes back to the local s3 service.
# Copy the files across first; see deploy/README.md.
set -eu
umask 077
cd /opt/execpod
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
docker compose -f docker-compose.yml -f docker-compose.edge.yml --env-file .env up -d --no-deps --wait api
echo "API restarted; job files are in $(docker exec execpod-api-1 printenv S3_ENDPOINT)"
