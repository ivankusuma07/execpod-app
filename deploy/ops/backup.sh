#!/bin/sh
# Nightly ExecPod backup, run as root by /etc/cron.d/execpod:
#   1. Postgres: pg_dump in custom format, checked by listing its contents before it is kept.
#   2. Stored files: the bucket the API uses (R2 if .env has R2_ENDPOINT, else s3) mirrored with rclone; objects that later change or
#      disappear move to a dated folder, so 14 days of history are kept.
#   3. If ops/r2.env holds R2 keys, both are copied to a private Cloudflare R2 bucket. A failed copy fails the
#      backup, so last-success goes stale and health.sh raises the alert. Without keys, backups stay here.
set -eu
# The stack is the folder this script is installed in: /opt/execpod (testnet) or /opt/execpod-mainnet.
APP=$(cd "$(dirname "$0")/.." && pwd)
STACK=$(basename "$APP")
DIR=${BACKUP_DIR:-/var/backups/$STACK}
KEEP_DAYS=${KEEP_DAYS:-14}
ENV_FILE=$APP/.env
R2_ENV=${R2_ENV:-$APP/ops/r2.env}
# R2_BACKUP_BUCKET in r2.env may name a folder too ("execpod-backups/mainnet"), so two stacks can share one bucket.
R2_BUCKET=${R2_BUCKET:-$(sed -n 's/^R2_BACKUP_BUCKET=//p' "$R2_ENV" 2>/dev/null || true)}
R2_BUCKET=${R2_BUCKET:-$STACK-backups}
RCLONE_IMAGE=rclone/rclone:1.76.1
ts=$(date -u +%Y%m%dT%H%M%SZ)
umask 077
mkdir -p "$DIR/db" "$DIR/files/current" "$DIR/files/changed"
log() { echo "$(date -u +%FT%TZ) $*"; }

out="$DIR/db/execpod-$ts.dump"
docker exec "$STACK-postgres-1" pg_dump -U execpod -d execpod -Fc >"$out.part"
docker exec -i "$STACK-postgres-1" pg_restore -l <"$out.part" >/dev/null
mv "$out.part" "$out"
log "db ok $(du -h "$out" | cut -f1) $out"

# Only the two storage keys go to the rclone container, never the wallet keys in .env.
keys=$(mktemp)
trap 'rm -f "$keys"' EXIT
if grep -q '^R2_ENDPOINT=.' "$ENV_FILE"; then
  sed -n 's/^R2_ENDPOINT=/RCLONE_CONFIG_SRC_ENDPOINT=/p
    s/^R2_FILES_ACCESS_KEY_ID=/RCLONE_CONFIG_SRC_ACCESS_KEY_ID=/p
    s/^R2_FILES_SECRET_ACCESS_KEY=/RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY=/p' "$ENV_FILE" >"$keys"
  printf '%s\n' RCLONE_CONFIG_SRC_PROVIDER=Cloudflare RCLONE_CONFIG_SRC_REGION=auto >>"$keys"
else
  sed -n 's/^S3_ACCESS_KEY_ID=/RCLONE_CONFIG_SRC_ACCESS_KEY_ID=/p
    s/^S3_SECRET_ACCESS_KEY=/RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY=/p' "$ENV_FILE" >"$keys"
  printf '%s\n' RCLONE_CONFIG_SRC_PROVIDER=SeaweedFS RCLONE_CONFIG_SRC_REGION=us-east-1 \
    RCLONE_CONFIG_SRC_ENDPOINT=http://s3:9000 >>"$keys"
fi
grep '^S3_BUCKET=' "$ENV_FILE" >>"$keys"
docker run --rm --network "${STACK}_internal" --env-file "$keys" \
  -v "$DIR/files:/backup" --entrypoint sh "$RCLONE_IMAGE" -c '
    export RCLONE_CONFIG_SRC_TYPE=s3 RCLONE_CONFIG_SRC_NO_CHECK_BUCKET=true
    rclone sync "src:$S3_BUCKET" /backup/current --backup-dir "/backup/changed/'"$ts"'" --stats-one-line -q'
log "files ok $(du -sh "$DIR/files/current" | cut -f1) mirrored"

find "$DIR/db" -name 'execpod-*.dump' -mtime +"$KEEP_DAYS" -delete
find "$DIR/files/changed" -mindepth 1 -maxdepth 1 -type d -mtime +"$KEEP_DAYS" -exec rm -rf {} +

if [ -f "$R2_ENV" ] && grep -q '^R2_BACKUP_SECRET_ACCESS_KEY=.' "$R2_ENV"; then
  # Same layout and history as the local copy. The container sees the backup folder read-only.
  sed -n 's/^R2_ENDPOINT=/RCLONE_CONFIG_R2_ENDPOINT=/p
    s/^R2_BACKUP_ACCESS_KEY_ID=/RCLONE_CONFIG_R2_ACCESS_KEY_ID=/p
    s/^R2_BACKUP_SECRET_ACCESS_KEY=/RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=/p' "$R2_ENV" >"$keys"
  docker run --rm --env-file "$keys" -v "$DIR:/backup:ro" --entrypoint sh "$RCLONE_IMAGE" -c '
    set -e
    export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_REGION=auto \
      RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
    b="r2:'"$R2_BUCKET"'"
    rclone copy /backup/db "$b/db" --include "execpod-*.dump" -q
    rclone sync /backup/files/current "$b/files/current" --backup-dir "$b/files/changed/'"$ts"'" -q
    rclone check /backup/db "$b/db" --include "execpod-*.dump" --one-way -q
    rclone check /backup/files/current "$b/files/current" -q
    rclone delete "$b/db" --min-age '"$KEEP_DAYS"'d -q
    # By folder date: a moved object keeps its old modification time.
    cutoff=$(date -u -d "@$(($(date -u +%s) - '"$KEEP_DAYS"' * 86400))" +%Y%m%dT%H%M%SZ)
    for d in $(rclone lsf --dirs-only "$b/files/changed" 2>/dev/null); do
      if expr "${d%/}" "<" "$cutoff" >/dev/null; then rclone delete "$b/files/changed/${d%/}" -q; fi
    done'
  log "r2 ok copied and checked against $R2_BUCKET"
else
  log "r2 skipped: no keys in $R2_ENV"
fi
date -u +%s >"$DIR/last-success"
log "backup done"
