import type { Address } from "viem";
import type { Db } from "./db/client.js";
import type { FacilitatorClient } from "./lib/facilitator.js";
import type { RateLimiter } from "./lib/redis.js";
import type { Storage } from "./lib/storage.js";
import type { JobRepo } from "./services/jobs.js";
import type { Logger, Orchestrator } from "./services/orchestrator.js";

export interface AppSettings {
  chainId: number;
  publicBaseUrl: string;
  webOrigin: string;
  usdg: Address;
  payTo: Address;
  registry: Address | null;
  markupBps: number;
  minJobFeeBase: bigint;
  apiSecret: string;
  jobsEnabled: boolean;
  maxConcurrency: number;
}

export interface AppDeps {
  settings: AppSettings;
  db: Db;
  repo: JobRepo;
  limiter: RateLimiter;
  storage: Storage;
  facilitator: FacilitatorClient;
  orchestrator: Pick<Orchestrator, "kick">;
  log: Logger;
  now?: () => number;
}

export const LIMITS = {
  freePerIpPerMin: 60,
  jobsPerIpPerMin: 30,
  jobsPerWalletPerMin: 10,
  concurrentPerWallet: 3,
};
