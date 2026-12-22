import { hashBytes } from "@execpod/shared/ids";
import { jobResponseSchema, type JobResponse } from "@execpod/shared/schemas/api";
import { apiJson } from "./api";

export type OutputAuth = { accessToken: string } | { signature: string; timestamp: number };

export const outputAccessMessage = (jobId: string, ts: number) =>
  `ExecPod output access ${jobId.toLowerCase()} ${ts}`;

export function getJob(jobId: string, auth?: OutputAuth): Promise<JobResponse> {
  const headers: Record<string, string> = !auth
    ? {}
    : "accessToken" in auth
      ? { authorization: `Bearer ${auth.accessToken}` }
      : { "x-execpod-signature": auth.signature, "x-execpod-timestamp": String(auth.timestamp) };
  return apiJson(`/v1/jobs/${jobId.toLowerCase()}`, jobResponseSchema, { headers });
}

/** The output bytes exactly as stored (inline or downloaded), or null when not released to this caller. */
export async function outputBytes(job: JobResponse): Promise<Uint8Array | null> {
  if (job.output_inline != null) {
    if (job.output_encoding === "base64") {
      const bin = atob(job.output_inline);
      return Uint8Array.from(bin, (c) => c.charCodeAt(0));
    }
    return new TextEncoder().encode(job.output_inline);
  }
  if (job.output_url) {
    const r = await fetch(job.output_url);
    if (!r.ok) throw new Error(`Output download failed (HTTP ${r.status}).`);
    return new Uint8Array(await r.arrayBuffer());
  }
  return null;
}

/** keccak256 over the raw bytes, the same function the worker used for output_hash. */
export const keccakOf = (b: Uint8Array) => hashBytes(b);
