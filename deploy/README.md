# Deployment (VPS + Vercel)

`web` deploys to Vercel. Everything else runs on one Ubuntu 24.04 VPS with Docker Compose (Section 17).

## Stack

| Service | Image | Exposed |
|---|---|---|
| `caddy` | `caddy:2-alpine` | 80/443 (`api.<domain>`, `files.<domain>`) |
| `api` | `ghcr.io/<owner>/execpod-api` | internal only |
| `facilitator` | `ghcr.io/<owner>/execpod-facilitator` | internal only, exactly one replica |
| `postgres` | `postgres:16-alpine` | internal only |
| `redis` | `redis:7-alpine` | internal only |
| `s3` | `chrislusf/seaweedfs:4.58` (S3 gateway) | internal; public downloads via Caddy |

Object storage is SeaweedFS's S3 gateway. MinIO no longer publishes container images (Docker Hub
and Quay both 404), so the brief's MinIO default was swapped. The code only uses the S3 API, so moving to
Cloudflare R2 needs no code change: see "Job files in R2" below.

## One-time VPS setup

1. SSH keys only, `PermitRootLogin no`, `ufw allow 22,80,443/tcp`, fail2ban, unattended-upgrades.
2. Install Docker Engine + compose plugin. `docker login ghcr.io` with a read-only token.
3. `/opt/execpod/.env` (root-owned, `chmod 600`) with every server key from `.env.example`, plus
   `POSTGRES_PASSWORD`, `API_DOMAIN`, `FILES_DOMAIN`, and `S3_PUBLIC_ENDPOINT=https://<FILES_DOMAIN>`.
4. DNS A records for `API_DOMAIN` and `FILES_DOMAIN` → VPS. Caddy obtains certificates automatically.

## Deploy

Run the `deploy` workflow (manual) with `testnet` or `mainnet`. It builds both images, pushes them to GHCR,
copies `docker-compose.yml` + `Caddyfile`, runs migrations as a one-off container, then `up -d`.
Secrets needed in the GitHub environment: `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`.

## Shared edge proxy (current testnet VPS)

The testnet VPS already runs a shared Caddy (`/opt/edge`) that owns ports 80/443 for several projects, so the
bundled `caddy` service is disabled there with `docker-compose.edge.yml`:

```bash
cd /opt/execpod
C="docker compose -f docker-compose.yml -f docker-compose.edge.yml --env-file .env"
$C up -d postgres redis s3 files
$C --profile migrate run --rm migrate
$C up -d api facilitator          # once .env has the wallet, key and contract values
```

- Only `api` (alias `execpod-api`) and `files` (alias `execpod-files`) join the external `edge` network.
  `files` is a Caddy relay for the S3 port alone: SeaweedFS's master, volume and filer ports have no auth,
  so the `s3` container itself stays on the internal network.
- `execpod.caddy` goes in `/opt/edge/sites/`. Validate, then reload:
  `docker exec edge-caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`, then the same with `reload`.
- Addresses: `https://testnet-api.execpod.run` (the older `https://execpod-api.185-147-159-149.sslip.io` still works) and
  `https://execpod-files.185-147-159-149.sslip.io`. Mainnet uses `https://api.execpod.run` and `https://files.execpod.run`
  (`execpod-mainnet.caddy`).

## Mainnet stack

Mainnet runs on the same VPS as a second Compose project in `/opt/execpod-mainnet`, with its own `.env`, database,
volumes, network, wallets and keys. `COMPOSE_PROJECT_NAME=execpod-mainnet` and `EDGE_ALIAS=execpod-mainnet` in that
`.env` keep it apart from testnet; the scripts in `ops/` act on the folder they are installed in.

It has been public at `https://api.execpod.run` with jobs on since 2026-12-28. To update it:

```bash
cd /opt/execpod-mainnet
docker compose -f docker-compose.yml -f docker-compose.edge.yml --env-file .env up -d --wait
```

To stop new paid jobs, set `JOBS_ENABLED=false` in `.env` and restart only the API; running jobs still finish and settle:

```bash
docker compose -f docker-compose.yml -f docker-compose.edge.yml --env-file .env up -d --wait api
```

The launch steps, in order (1 to 5 are done; in 6, the paid jobs are still to run):

1. Fund the facilitator, relayer and deployer, then deploy the registry (`contracts/README.md`) with
   `REGISTRY_OWNER` = the revenue/owner wallet and `RELAYER_ADDRESS` = the mainnet relayer.
2. Pin the registry in `packages/shared/src/addresses.ts`, release a new SDK and MCP version, and set
   `RECEIPT_REGISTRY_ADDRESS` and `REGISTRY_DEPLOY_BLOCK` in `.env`.
3. Set `RUNPOD_API_KEY` and the endpoint IDs, and R2. Mainnet currently shares testnet's Runpod key, R2 keys and
   `execpod-artifacts` bucket (object names hold random IDs); its backups go to `execpod-backups/mainnet`, set by
   `R2_BACKUP_BUCKET` in `ops/r2.env`. Replacing a key therefore means replacing it in both stacks.
4. Set `PUBLIC_BASE_URL`, `WEB_ORIGIN`, `API_DOMAIN` and `FILES_DOMAIN`, install `execpod-mainnet.caddy` in `/opt/edge/sites/`, and start with `docker-compose.edge.yml` too.
5. Create `/var/log/execpod-mainnet`, install `ops/execpod-mainnet.cron` and `ops/execpod-mainnet.logrotate`, and put the
   Telegram values in `ops/health.env`.
6. Set `JOBS_ENABLED=true`, run one paid job per template, and verify each receipt before announcing it.

`apps/api/test/fork.mainnet.e2e.test.ts` rehearses a paid job in real USDG on a local fork of mainnet.

## Local development

```bash
docker compose -f deploy/docker-compose.dev.yml up -d   # postgres, redis, s3 on 127.0.0.1
pnpm --filter @execpod/facilitator dev
pnpm --filter @execpod/api dev
```

## Job files in R2

The testnet VPS keeps job inputs and outputs in the private R2 bucket `execpod-artifacts`: downloads are several times
faster than from the VPS. `docker-compose.yml` uses R2 when `.env` has the `R2_*` lines, otherwise the `s3` service.

1. Bucket CORS: allow `GET` and `PUT` from the web origin (`https://www.execpod.run`), any header.
2. Add the R2 endpoint to `NEXT_PUBLIC_FILES_ORIGIN` on Vercel and redeploy the web app, or its CSP blocks the files.
3. Copy the existing objects from `s3` to the bucket with rclone, then run `ops/use-r2-files.sh`. Copy once more
   afterwards for anything written in between.

`ops/use-r2-files.sh off` goes back to `s3`; first copy back whatever was written to R2 meanwhile.

## Backups and health check

Scripts in `deploy/ops/`, installed to `/opt/execpod/ops/`, scheduled by `/etc/cron.d/execpod`
(from `execpod.cron`). Logs rotate weekly via `/etc/logrotate.d/execpod`.

| Script | When | What |
|---|---|---|
| `backup.sh` | 03:15 UTC daily | `pg_dump` (checked with `pg_restore -l`) to `/var/backups/execpod/db/`, plus an rclone mirror of the S3 bucket to `files/current/`. Changed or deleted objects move to `files/changed/<timestamp>/`. Keeps 14 days. Then copies both to the private R2 bucket `execpod-backups`, checks the copy, and keeps 14 days of history there too. Log: `/var/log/execpod/backup.log`. |
| `restore-test.sh` | by hand | Restores the newest dump into a throwaway Postgres with no network and prints the table and job counts. `--r2` uses the newest dump in R2 instead of the local one. |
| `set-r2-keys.sh` | by hand | Asks for the R2 keys without showing them and writes `ops/r2.env` (root only). Run it again to replace the keys; the API restarts with the new files key. |
| `set-secret.sh runpod\|telegram` | by hand | Asks for a new Runpod key or Telegram bot token without showing it, checks that it works, then saves it. |
| `use-r2-files.sh` | by hand | Switches the API's job files to R2, or back to `s3` with `off`. |
| `health.sh` | every 5 min | Checks that containers are running, API and facilitator health, the files gateway (expects 403), facilitator/relayer gas (`MIN_GAS_WEI`), disk use under 85%, and a backup in the last 26 h. Writes one line to `/var/log/execpod/health.log`, plus `ALERT`/`RECOVERED` lines when the state changes. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in `ops/health.env` to also get those messages on Telegram. |

`health.env` holds public values only; copy it from `health.env.example`. The backup container gets only the
S3 keys, never the wallet keys in `.env`.

`r2.env` holds one token per bucket, each with Object Read & Write on its own bucket only. If the R2 copy fails,
the backup does not count as done and `health.sh` alerts once the last good one is 26 h old. Run
`restore-test.sh --r2` after any Postgres upgrade.

To restore after losing the server: download the newest `db/execpod-*.dump` and `files/current/` from the bucket,
`pg_restore` the dump into an empty `execpod` database, and copy the files into the S3 bucket.
