import { ExecPodClient } from "@execpod/sdk";
import { env } from "./env";

/** Read-only SDK client (no account): receipt verification against the API and the chain RPC. */
export const readClient = new ExecPodClient({
  apiBaseUrl: env.apiBaseUrl,
  chainId: env.chainId,
  rpcUrl: env.rpcUrl,
});

/** The playground keeps each job's access token for this tab only, so its receipt page can fetch the output. */
export const tokenKey = (jobId: string) => `execpod:token:${jobId.toLowerCase()}`;
