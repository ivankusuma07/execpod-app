#!/bin/bash
# Asks for the Cloudflare R2 keys (typing is hidden) and saves them to ops/r2.env, readable by root only.
# If the API keeps its job files in R2 (.env has R2_ENDPOINT), it also gets the new files key and restarts.
set -eu
umask 077
app=$(cd "$(dirname "$0")/.." && pwd)
stack=$(basename "$app")
f=${R2_ENV:-$app/ops/r2.env}
keep=$(grep -E '^R2_(ENDPOINT|BACKUP_BUCKET)=' "$f")
ask() { # name, label, length
  local v
  while :; do
    read -rsp "$2: " v || exit 1
    v=$(printf %s "$v" | tr -d '[:space:]')
    if [[ $v =~ ^[0-9a-f]{$3}$ ]]; then echo "ok"; break; fi
    echo "that is not a $3-character key, try again"
  done
  printf '%s=%s\n' "$1" "$v" >>"$f.new"
}
printf '%s\n' "$keep" >"$f.new"
trap 'rm -f "$f.new"' EXIT
echo "Paste each key and press Enter. Nothing is shown while you paste."
ask R2_BACKUP_ACCESS_KEY_ID "$stack-backups token, Access Key ID" 32
ask R2_BACKUP_SECRET_ACCESS_KEY "$stack-backups token, Secret Access Key" 64
ask R2_FILES_ACCESS_KEY_ID "$stack-files token, Access Key ID" 32
ask R2_FILES_SECRET_ACCESS_KEY "$stack-files token, Secret Access Key" 64
mv "$f.new" "$f"
echo "Saved."
if grep -q '^R2_ENDPOINT=.' "$app/.env"; then "$app/ops/use-r2-files.sh"; fi
