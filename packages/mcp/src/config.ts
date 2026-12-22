import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { parseUsdg } from "@execpod/sdk";

const usdg = z.string().regex(/^\d+(\.\d{1,6})?$/, "USDG amount like 0.50");

const schema = z.object({
  EXECPOD_API_BASE_URL: z.url(),
  EXECPOD_CHAIN_ID: z.enum(["46630", "4663"]).default("46630"),
  EXECPOD_RPC_URL: z.url().optional(),
  /** Empty = read-only mode (run_job is not registered). */
  EXECPOD_PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "0x + 64 hex")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  MAX_JOB_USDG: usdg.default("0.50"),
  DAILY_CAP_USDG: usdg.default("5.00"),
  EXECPOD_HOME: z.string().optional(),
});

export interface McpConfig {
  apiBaseUrl: string;
  chainId: 46630 | 4663;
  rpcUrl?: string;
  privateKey?: `0x${string}`;
  maxJobBase: bigint;
  dailyCapBase: bigint;
  ledgerPath: string;
  workdir: string;
}

/** Config errors name keys only; values (a private key in particular) are never echoed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, workdir = process.cwd()): McpConfig {
  const r = schema.safeParse(env);
  if (!r.success) {
    const keys = [...new Set(r.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new Error(`execpod-mcp: invalid configuration for ${keys}. See the execpod-mcp README.`);
  }
  const c = r.data;
  return {
    apiBaseUrl: c.EXECPOD_API_BASE_URL,
    chainId: Number(c.EXECPOD_CHAIN_ID) as 46630 | 4663,
    ...(c.EXECPOD_RPC_URL ? { rpcUrl: c.EXECPOD_RPC_URL } : {}),
    ...(c.EXECPOD_PRIVATE_KEY ? { privateKey: c.EXECPOD_PRIVATE_KEY as `0x${string}` } : {}),
    maxJobBase: parseUsdg(c.MAX_JOB_USDG),
    dailyCapBase: parseUsdg(c.DAILY_CAP_USDG),
    ledgerPath: join(c.EXECPOD_HOME ?? join(homedir(), ".execpod"), "spend.json"),
    workdir,
  };
}
