#!/bin/sh
# ExecPod health check, run every 5 minutes by /etc/cron.d/execpod. Appends one line per run to
# /var/log/<stack>/health.log ("OK" or "WARN <problems>"), plus ALERT/RECOVERED lines when the state flips.
# If ops/health.env sets TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID, state flips are also sent there.
set -u
# The stack is the folder this script is installed in: /opt/execpod (testnet) or /opt/execpod-mainnet.
APP=$(cd "$(dirname "$0")/.." && pwd)
STACK=$(basename "$APP")
OPS=$APP/ops
LOG=/var/log/$STACK/health.log
STATE=/var/lib/$STACK/health.state
BACKUP_DIR=${BACKUP_DIR:-/var/backups/$STACK}
mkdir -p "$(dirname "$LOG")" "$(dirname "$STATE")"
# health.env: API_DOMAIN, FILES_DOMAIN, RPC_URL, FACILITATOR_ADDRESS, RELAYER_ADDRESS, MIN_GAS_WEI (public values only)
. "$OPS/health.env"
problems=""
add() { problems="${problems:+$problems; }$1"; }

# Job files are in R2 when .env has R2_ENDPOINT; the local s3 and files containers then no longer matter.
R2=$(sed -n 's/^R2_ENDPOINT=//p' "$APP/.env")
for s in api facilitator postgres redis $([ -n "$R2" ] || echo s3 files); do
  [ "$(docker inspect -f '{{.State.Running}}' "$STACK-$s-1" 2>/dev/null)" = true ] || add "$s not running"
done
curl -fsS -m 15 "https://$API_DOMAIN/v1/health" 2>/dev/null | grep -q '"ok":true' || add "api health failed"
docker exec "$STACK-api-1" wget -qO- -T 10 http://facilitator:8788/health 2>/dev/null | grep -q '"ok":true' ||
  add "facilitator health failed"
if [ -n "$R2" ]; then
  # Through the API's own settings, so a revoked or replaced key is noticed too.
  docker exec "$STACK-api-1" node --input-type=module -e '
    import { S3Client, HeadBucketCommand } from "@aws-sdk/client-s3";
    const e = process.env;
    await new S3Client({ endpoint: e.S3_ENDPOINT, region: e.S3_REGION, forcePathStyle: true, maxAttempts: 2,
      credentials: { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY },
    }).send(new HeadBucketCommand({ Bucket: e.S3_BUCKET }), { abortSignal: AbortSignal.timeout(15000) });
  ' >/dev/null 2>&1 || add "R2 job files not reachable"
else
  code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "https://$FILES_DOMAIN/")
  [ "$code" = 403 ] || add "files gateway returned $code (expected 403)"
fi

for w in "facilitator $FACILITATOR_ADDRESS" "relayer $RELAYER_ADDRESS"; do
  set -- $w
  hex=$(curl -fsS -m 15 -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_getBalance\",\"params\":[\"$2\",\"latest\"]}" "$RPC_URL" |
    jq -r '.result // empty' 2>/dev/null)
  n=${hex#0x}
  if [ -z "$n" ]; then add "$1 balance unreadable"
  elif [ ${#n} -le 15 ] && [ "$(printf '%d' "0x$n")" -lt "$MIN_GAS_WEI" ]; then add "$1 gas low ($2)"
  fi
done

used=$(df --output=pcent / | tail -1 | tr -dc 0-9)
[ "$used" -lt 85 ] || add "disk ${used}% full"
if [ -f "$BACKUP_DIR/last-success" ]; then
  age=$(( $(date -u +%s) - $(cat "$BACKUP_DIR/last-success") ))
  [ "$age" -lt 93600 ] || add "last backup $((age / 3600))h old"
else
  add "no successful backup yet"
fi

now=$(date -u +%FT%TZ)
prev=$(cat "$STATE" 2>/dev/null || echo OK)
if [ -z "$problems" ]; then state=OK; line="$now OK"; else state=WARN; line="$now WARN $problems"; fi
echo "$line" >>"$LOG"
if [ "$state" != "$prev" ]; then
  [ "$state" = WARN ] && msg="ALERT $STACK: $problems" || msg="RECOVERED $STACK: all checks pass"
  echo "$now $msg" >>"$LOG"
  if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
    curl -fsS -m 15 -o /dev/null "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/sendMessage" \
      --data-urlencode "chat_id=$TELEGRAM_CHAT_ID" --data-urlencode "text=$msg" || echo "$now telegram send failed" >>"$LOG"
  fi
fi
echo "$state" >"$STATE"
