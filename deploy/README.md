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
Cloudflare R2 is an env change (`S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, keys).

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

## Local development

```bash
docker compose -f deploy/docker-compose.dev.yml up -d   # postgres, redis, s3 on 127.0.0.1
pnpm --filter @execpod/facilitator dev
pnpm --filter @execpod/api dev
```

## Backups

Nightly `pg_dump` and an S3 bucket sync to off-server storage, kept 14 days. Test a restore before mainnet.
