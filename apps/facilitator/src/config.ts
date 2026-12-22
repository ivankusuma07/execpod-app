import { z } from "zod";
import { addressSchema } from "@execpod/shared";

const hexKey = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected a 32-byte hex private key");

export const configSchema = z.object({
  PORT: z.coerce.number().int().default(8788),
  CHAIN_ID: z.coerce.number().int().default(46630),
  RPC_URL: z.url(),
  FACILITATOR_PRIVATE_KEY: hexKey,
  /** Shared secret: only the ExecPod API may call /verify and /settle. */
  FACILITATOR_API_KEY: z.string().min(32),
  /** Only payments of this token… */
  USDG_ADDRESS: addressSchema,
  /** …to this payee are accepted, so the hot wallet cannot be used to move anything else. */
  REVENUE_WALLET_ADDRESS: addressSchema,
  /** Optional: Postgres for the cross-process settle lock (Section 17). */
  DATABASE_URL: z.string().optional(),
  CONFIRMATION_TIMEOUT_MS: z.coerce.number().int().default(60_000),
  LOG_LEVEL: z.string().default("info"),
});
export type FacilitatorConfig = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): FacilitatorConfig {
  const r = configSchema.safeParse(env);
  if (!r.success) {
    // Report only which keys are wrong, never their values.
    const keys = [...new Set(r.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new Error(`Invalid facilitator config: ${keys}`);
  }
  return r.data;
}
