#!/bin/sh
# Nightly ExecPod backup, run as root by /etc/cron.d/execpod:
#   1. Postgres: pg_dump in custom format, checked by listing its contents before it is kept.
#   2. Stored files: the S3 bucket mirrored over the S3 API with rclone; objects that later change or
#      disappear move to a dated folder, so 14 days of history are kept.
# Backups stay on this server: copy /var/backups/execpod off it (see deploy/README.md).
set -eu
DIR=${BACKUP_DIR:-/var/backups/execpod}
KEEP_DAYS=${KEEP_DAYS:-14}
ENV_FILE=/opt/execpod/.env
RCLONE_IMAGE=rclone/rclone:1.76.1
ts=$(date -u +%Y%m%dT%H%M%SZ)
umask 077
mkdir -p "$DIR/db" "$DIR/files/current" "$DIR/files/changed"
log() { echo "$(date -u +%FT%TZ) $*"; }

out="$DIR/db/execpod-$ts.dump"
docker exec execpod-postgres-1 pg_dump -U execpod -d execpod -Fc >"$out.part"
docker exec -i execpod-postgres-1 pg_restore -l <"$out.part" >/dev/null
mv "$out.part" "$out"
log "db ok $(du -h "$out" | cut -f1) $out"

# Only the two storage keys go to the rclone container, never the wallet keys in .env.
keys=$(mktemp)
trap 'rm -f "$keys"' EXIT
grep -E '^(S3_ACCESS_KEY_ID|S3_SECRET_ACCESS_KEY|S3_BUCKET)=' "$ENV_FILE" >"$keys"
docker run --rm --network execpod_internal --env-file "$keys" \
  -v "$DIR/files:/backup" --entrypoint sh "$RCLONE_IMAGE" -c '
    export RCLONE_CONFIG_SRC_TYPE=s3 RCLONE_CONFIG_SRC_PROVIDER=SeaweedFS \
      RCLONE_CONFIG_SRC_ENDPOINT=http://s3:9000 RCLONE_CONFIG_SRC_REGION=us-east-1 \
      RCLONE_CONFIG_SRC_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
    rclone sync "src:$S3_BUCKET" /backup/current --backup-dir "/backup/changed/'"$ts"'" --stats-one-line -q'
log "files ok $(du -sh "$DIR/files/current" | cut -f1) mirrored"

find "$DIR/db" -name 'execpod-*.dump' -mtime +"$KEEP_DAYS" -delete
find "$DIR/files/changed" -mindepth 1 -maxdepth 1 -type d -mtime +"$KEEP_DAYS" -exec rm -rf {} +
date -u +%s >"$DIR/last-success"
log "backup done"
