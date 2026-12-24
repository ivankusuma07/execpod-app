#!/bin/sh
# Restores the newest database backup into a throwaway Postgres (no network) and reports what it holds.
# Proves the dumps are usable; touches nothing live. With --r2 it downloads the newest dump from Cloudflare R2.
set -eu
# The stack is the folder this script is installed in: /opt/execpod (testnet) or /opt/execpod-mainnet.
APP=$(cd "$(dirname "$0")/.." && pwd)
STACK=$(basename "$APP")
DIR=${BACKUP_DIR:-/var/backups/$STACK}
name=$STACK-restore-test-$$
umask 077
tmp=$(mktemp -d)
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
if [ "${1:-}" = "--r2" ]; then
  R2_BUCKET=${R2_BUCKET:-$(sed -n 's/^R2_BACKUP_BUCKET=//p' "${R2_ENV:-$APP/ops/r2.env}")}
  sed -n 's/^R2_ENDPOINT=/RCLONE_CONFIG_R2_ENDPOINT=/p
    s/^R2_BACKUP_ACCESS_KEY_ID=/RCLONE_CONFIG_R2_ACCESS_KEY_ID=/p
    s/^R2_BACKUP_SECRET_ACCESS_KEY=/RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=/p' "${R2_ENV:-$APP/ops/r2.env}" >"$tmp/keys"
  mkdir "$tmp/db"
  docker run --rm --env-file "$tmp/keys" -v "$tmp/db:/out" --entrypoint sh rclone/rclone:1.76.1 -c '
    set -e
    export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_REGION=auto \
      RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
    b="r2:'"${R2_BUCKET:-$STACK-backups}"'/db"
    newest=$(rclone lsf "$b" --include "execpod-*.dump" -q | sort | tail -1)
    [ -n "$newest" ] || { echo "restore-test: no dump in R2"; exit 1; }
    rclone copy "$b/$newest" /out -q'
  DIR=$tmp
  echo "restore-test: using the dump downloaded from R2"
fi
dump=$(ls -1t "$DIR"/db/execpod-*.dump | head -1)
docker run -d --rm --name "$name" --network none -e POSTGRES_PASSWORD=restore-test postgres:16-alpine >/dev/null
i=0
until docker exec "$name" pg_isready -U postgres -q 2>/dev/null && docker exec "$name" psql -U postgres -tAc 'select 1' >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 60 ] || { echo "restore-test: postgres did not start"; exit 1; }; sleep 1
done
docker exec "$name" createdb -U postgres execpod
docker exec -i "$name" pg_restore -U postgres -d execpod --no-owner --exit-on-error <"$dump"
tables=$(docker exec "$name" psql -U postgres -d execpod -tAc "select count(*) from information_schema.tables where table_schema='public'")
jobs=$(docker exec "$name" psql -U postgres -d execpod -tAc 'select count(*) from jobs')
live=$(docker exec "$STACK-postgres-1" psql -U execpod -d execpod -tAc 'select count(*) from jobs')
echo "restore-test ok: $(basename "$dump"): $tables tables, $jobs jobs restored ($live jobs live now)"
