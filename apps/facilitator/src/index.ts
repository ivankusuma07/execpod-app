import { serve } from "@hono/node-server";
import { x402Facilitator } from "@x402/core/facilitator";
import { UptoEvmScheme } from "@x402/evm/upto/facilitator";
import pino from "pino";
import type { Hex } from "viem";
import { caip2 } from "@execpod/shared";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { memoryLock, postgresLock } from "./lock.js";
import { createSigner } from "./signer.js";

const cfg = loadConfig();
const log = pino({
  level: cfg.LOG_LEVEL,
  redact: ["req.headers.authorization", "*.signature", "*_KEY", "*_SECRET"],
});

const { signer, address } = createSigner({
  chainId: cfg.CHAIN_ID,
  rpcUrl: cfg.RPC_URL,
  privateKey: cfg.FACILITATOR_PRIVATE_KEY as Hex,
  confirmationTimeoutMs: cfg.CONFIRMATION_TIMEOUT_MS,
});

const core = new x402Facilitator().register(caip2(cfg.CHAIN_ID), new UptoEvmScheme(signer));
const lock = cfg.DATABASE_URL ? postgresLock(cfg.DATABASE_URL, address) : memoryLock();

const app = createApp({
  core,
  lock,
  apiKey: cfg.FACILITATOR_API_KEY,
  chainId: cfg.CHAIN_ID,
  usdgAddress: cfg.USDG_ADDRESS,
  revenueWallet: cfg.REVENUE_WALLET_ADDRESS,
  log,
});

const server = serve({ fetch: app.fetch, port: cfg.PORT }, () =>
  log.info({ port: cfg.PORT, chainId: cfg.CHAIN_ID, facilitator: address }, "facilitator listening"),
);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close();
    void lock.close().finally(() => process.exit(0));
  });
}
