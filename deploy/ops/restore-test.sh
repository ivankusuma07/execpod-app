#!/bin/sh
# Restores the newest database backup into a throwaway Postgres (no network) and reports what it holds.
# Proves the dumps are usable; touches nothing live.
set -eu
DIR=${BACKUP_DIR:-/var/backups/execpod}
dump=$(ls -1t "$DIR"/db/execpod-*.dump | head -1)
name=execpod-restore-test-$$
docker run -d --rm --name "$name" --network none -e POSTGRES_PASSWORD=restore-test postgres:16-alpine >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
i=0
until docker exec "$name" pg_isready -U postgres -q 2>/dev/null && docker exec "$name" psql -U postgres -tAc 'select 1' >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 60 ] || { echo "restore-test: postgres did not start"; exit 1; }; sleep 1
done
docker exec "$name" createdb -U postgres execpod
docker exec -i "$name" pg_restore -U postgres -d execpod --no-owner --exit-on-error <"$dump"
tables=$(docker exec "$name" psql -U postgres -d execpod -tAc "select count(*) from information_schema.tables where table_schema='public'")
jobs=$(docker exec "$name" psql -U postgres -d execpod -tAc 'select count(*) from jobs')
live=$(docker exec execpod-postgres-1 psql -U execpod -d execpod -tAc 'select count(*) from jobs')
echo "restore-test ok: $(basename "$dump"): $tables tables, $jobs jobs restored ($live jobs live now)"
