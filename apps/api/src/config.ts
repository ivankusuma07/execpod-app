import { z } from "zod";
import { addressSchema, DEFAULT_JOB_FEE_BASE, formatUsdg, isUsdgString } from "@execpod/shared";

const bool = z.enum(["true", "false"]).transform((v) => v === "true");
const hexKey = z.string().regex(/^0x[0-9a-fA-F]{64}$/);

export const configSchema = z
  .object({
    PORT: z.coerce.number().int().default(8787),
    PUBLIC_BASE_URL: z.url().default("http://localhost:8787"),
    WEB_ORIGIN: z.string().default("http://localhost:3000"),
    CHAIN_ID: z.coerce.number().int().default(46630),
    RPC_URL: z.url(),
    DATABASE_URL: z.string(),
    REDIS_URL: z.string(),
    // GPU workers: Runpod Serverless queue endpoints, one per template
    RUNPOD_API_KEY: z.string().optional(),
    RUNPOD_ENDPOINT_BATCH_INFERENCE: z.string().optional(),
    RUNPOD_ENDPOINT_EMBEDDING: z.string().optional(),
    RUNPOD_ENDPOINT_LIGHT_FINETUNE: z.string().optional(),
    // Object storage (S3 API)
    S3_ENDPOINT: z.string(),
    S3_PUBLIC_ENDPOINT: z.string().optional(),
    S3_REGION: z.string().default("us-east-1"),
    S3_BUCKET: z.string().default("execpod-artifacts"),
    S3_ACCESS_KEY_ID: z.string(),
    S3_SECRET_ACCESS_KEY: z.string(),
    // Payments
    X402_FACILITATOR_URL: z.url(),
    FACILITATOR_API_KEY: z.string().min(32),
    USDG_ADDRESS: addressSchema,
    REVENUE_WALLET_ADDRESS: addressSchema,
    PRICE_MARKUP_BPS: z.coerce.number().int().min(0).default(1000),
    /** Flat fee added to every charged job. */
    MIN_JOB_FEE_USDG: z
      .string()
      .refine(isUsdgString, "expected a USDG amount like 0.015")
      .default(formatUsdg(DEFAULT_JOB_FEE_BASE)),
    // Receipts
    RECEIPT_REGISTRY_ADDRESS: addressSchema.optional(),
    REGISTRY_DEPLOY_BLOCK: z.coerce.bigint().default(0n),
    RELAYER_PRIVATE_KEY: hexKey.optional(),
    // Ops
    /** Signs 402 quotes and access tokens. */
    API_SECRET: z.string().min(32),
    JOBS_ENABLED: bool.default(true),
    MAX_CONCURRENCY: z.coerce.number().int().positive().default(10),
    WORKER_ENABLED: bool.default(true),
    INDEXER_ENABLED: bool.default(true),
    LOG_LEVEL: z.string().default("info"),
  })
  .refine((c) => !c.RECEIPT_REGISTRY_ADDRESS || c.REGISTRY_DEPLOY_BLOCK > 0n, {
    // Otherwise the indexer backfills from genesis: millions of empty getLogs ranges.
    path: ["REGISTRY_DEPLOY_BLOCK"],
    message: "required when RECEIPT_REGISTRY_ADDRESS is set",
  });
export type ApiConfig = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const r = configSchema.safeParse(env);
  if (!r.success) {
    const keys = [...new Set(r.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new Error(`Invalid API config: ${keys}`);
  }
  return r.data;
}
