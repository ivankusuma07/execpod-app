#!/bin/bash
# Asks for a new secret (typing is hidden), checks that it works, and only then saves it:
#   set-secret.sh runpod     RUNPOD_API_KEY in .env; the API restarts with it
#   set-secret.sh telegram   TELEGRAM_BOT_TOKEN (and the chat ID, if missing) in ops/health.env
# The stack is the folder this script is installed in: /opt/execpod (testnet) or /opt/execpod-mainnet.
set -eu
umask 077
APP=$(cd "$(dirname "$0")/.." && pwd)
STACK=$(basename "$APP")
trap 'rm -f "$APP/.env.new" "$APP/ops/health.env.new"' EXIT
ask() { # label, pattern; the answer is left in REPLY
  while :; do
    read -rsp "$1: " REPLY || exit 1
    echo
    REPLY=$(printf %s "$REPLY" | tr -d '[:space:]')
    [[ $REPLY =~ $2 ]] && return
    echo "that does not look right, try again"
  done
}
save() { # file, name, value
  { grep -v "^$2=" "$1" || true; printf '%s=%s\n' "$2" "$3"; } >"$1.new"
  cat "$1.new" >"$1"
}
echo "Stack: $STACK. Nothing is shown while you paste."
case "${1:-}" in
runpod)
  ask "Runpod API key" '^rpa_[A-Za-z0-9]{20,}$'
  ids=$(sed -n 's/^RUNPOD_ENDPOINT_[A-Z_]*=//p' "$APP/.env")
  [ -n "$ids" ] || { echo "no RUNPOD_ENDPOINT_* in .env"; exit 1; }
  for id in $ids; do
    # The key goes through stdin, so it never shows up in the process list.
    code=$(printf 'header = "Authorization: Bearer %s"\n' "$REPLY" |
      curl -s -o /dev/null -m 15 -w '%{http_code}' -K - "https://api.runpod.ai/v2/$id/health") || true
    [ "$code" = 200 ] || { echo "Runpod refused this key for endpoint $id (HTTP $code). Nothing was changed."; exit 1; }
  done
  save "$APP/.env" RUNPOD_API_KEY "$REPLY"
  cd "$APP"
  files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$STACK-api-1" | tr ',' ':')
  COMPOSE_FILE=$files docker compose --env-file .env up -d --no-deps --wait api
  echo "Saved, and the API restarted with the new key. You can now delete the old key on Runpod."
  ;;
telegram)
  ask "Telegram bot token" '^[0-9]+:[A-Za-z0-9_-]{30,}$'
  token=$REPLY
  chat=$(sed -n 's/^TELEGRAM_CHAT_ID=//p' "$APP/ops/health.env")
  if [ -z "$chat" ]; then ask "Telegram chat ID" '^-?[0-9]+$'; chat=$REPLY; fi
  code=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$token" |
    curl -s -o /dev/null -m 15 -w '%{http_code}' -K - --data-urlencode "chat_id=$chat" \
      --data-urlencode "text=$STACK: alerts work with the new token") || true
  [ "$code" = 200 ] || { echo "Telegram refused it (HTTP $code). Nothing was changed."; exit 1; }
  save "$APP/ops/health.env" TELEGRAM_BOT_TOKEN "$token"
  save "$APP/ops/health.env" TELEGRAM_CHAT_ID "$chat"
  echo "Saved. A test message was sent to your chat."
  ;;
*)
  echo "usage: set-secret.sh runpod|telegram"
  exit 2
  ;;
esac
