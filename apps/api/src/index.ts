import { serve } from "@hono/node-server";
import pino from "pino";
import type { Address, Hex } from "viem";
import { parseUsdg } from "@execpod/shared";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { httpFacilitator } from "./lib/facilitator.js";
import { redisRateLimiter } from "./lib/redis.js";
import { viemRelayer } from "./lib/relayer.js";
import { s3Storage } from "./lib/storage.js";
import { runpodWorkers } from "./lib/workers.js";
import { Indexer } from "./services/indexer.js";
import { JobRepo } from "./services/jobs.js";
import { Orchestrator } from "./services/orchestrator.js";

const cfg = loadConfig();
const log = pino({
  level: cfg.LOG_LEVEL,
  redact: {
    paths: [
      "authorization",
      "*.authorization",
      "*.signature",
      "*.payment_signature",
      "*_KEY",
      "*_SECRET",
      "paymentPayload",
    ],
    censor: "[redacted]",
  },
});

if (process.env.RUN_MIGRATIONS !== "false") await runMigrations(cfg.DATABASE_URL);

const { db, sql } = createDb(cfg.DATABASE_URL);
const repo = new JobRepo(db);
const limiter = redisRateLimiter(cfg.REDIS_URL);
const storage = s3Storage({
  endpoint: cfg.S3_ENDPOINT,
  publicEndpoint: cfg.S3_PUBLIC_ENDPOINT,
  region: cfg.S3_REGION,
  bucket: cfg.S3_BUCKET,
  accessKeyId: cfg.S3_ACCESS_KEY_ID,
  secretAccessKey: cfg.S3_SECRET_ACCESS_KEY,
});
await storage.ensureBucket();
const facilitator = httpFacilitator(cfg.X402_FACILITATOR_URL, cfg.FACILITATOR_API_KEY);
const workers = runpodWorkers({
  apiKey: cfg.RUNPOD_API_KEY,
  endpoints: {
    "batch-inference": cfg.RUNPOD_ENDPOINT_BATCH_INFERENCE,
    embedding: cfg.RUNPOD_ENDPOINT_EMBEDDING,
    "light-finetune": cfg.RUNPOD_ENDPOINT_LIGHT_FINETUNE,
  },
});
if (cfg.WORKER_ENABLED && !cfg.RUNPOD_API_KEY)
  log.warn({}, "RUNPOD_API_KEY unset: every paid job will fail as failed_infra (charged $0)");
const relayer =
  cfg.RELAYER_PRIVATE_KEY && cfg.RECEIPT_REGISTRY_ADDRESS
    ? viemRelayer({
        chainId: cfg.CHAIN_ID,
        rpcUrl: cfg.RPC_URL,
        privateKey: cfg.RELAYER_PRIVATE_KEY as Hex,
        registry: cfg.RECEIPT_REGISTRY_ADDRESS as Address,
      })
    : null;
if (!relayer)
  log.warn({}, "RECEIPT_REGISTRY_ADDRESS / RELAYER_PRIVATE_KEY unset: receipts will stay pending");

const orchestrator = new Orchestrator({ db, repo, workers, storage, facilitator, relayer, log });
if (cfg.WORKER_ENABLED) orchestrator.start();

const indexer =
  cfg.INDEXER_ENABLED && cfg.RECEIPT_REGISTRY_ADDRESS
    ? new Indexer({
        db,
        chainId: cfg.CHAIN_ID,
        rpcUrl: cfg.RPC_URL,
        registry: cfg.RECEIPT_REGISTRY_ADDRESS as Address,
        deployBlock: cfg.REGISTRY_DEPLOY_BLOCK,
        log,
      })
    : null;
indexer?.start();

const app = createApp({
  settings: {
    chainId: cfg.CHAIN_ID,
    publicBaseUrl: cfg.PUBLIC_BASE_URL,
    webOrigin: cfg.WEB_ORIGIN,
    usdg: cfg.USDG_ADDRESS as Address,
    payTo: cfg.REVENUE_WALLET_ADDRESS as Address,
    registry: (cfg.RECEIPT_REGISTRY_ADDRESS as Address | undefined) ?? null,
    markupBps: cfg.PRICE_MARKUP_BPS,
    minJobFeeBase: parseUsdg(cfg.MIN_JOB_FEE_USDG),
    apiSecret: cfg.API_SECRET,
    jobsEnabled: cfg.JOBS_ENABLED,
    maxConcurrency: cfg.MAX_CONCURRENCY,
  },
  db,
  repo,
  limiter,
  storage,
  facilitator,
  orchestrator,
  log,
});

const server = serve({ fetch: app.fetch, port: cfg.PORT }, () =>
  log.info({ port: cfg.PORT, chainId: cfg.CHAIN_ID }, "api listening"),
);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    orchestrator.stop();
    indexer?.stop();
    server.close();
    void Promise.all([limiter.close(), sql.end({ timeout: 5 })]).finally(() => process.exit(0));
  });
}
