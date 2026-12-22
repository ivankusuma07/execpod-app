import { z } from "zod";
import { bytes32Schema, isoDateSchema } from "./common.js";
import { gpuTypeSchema } from "../templates.js";

export const exitStatusSchema = z.enum(["completed", "timeout", "failed_infra", "failed_user"]);

/**
 * The job the API sends as a Runpod Serverless job's `input`. Runpod caps a /run body at 10 MB,
 * so small inputs travel inline as base64 and larger ones as a short-lived pre-signed GET URL.
 * Outputs above the inline limit are PUT to `output_put_url` (one object key, short-lived).
 */
export const workerJobSchema = z
  .object({
    job_id: bytes32Schema,
    template_version: z.string(),
    model: z.string(),
    params: z.record(z.string(), z.unknown()),
    input_b64: z.string().nullable(),
    input_url: z.string().url().nullable(),
    output_put_url: z.string().url(),
    timeout_sec: z.number().int().positive(),
  })
  .refine((j) => (j.input_b64 === null) !== (j.input_url === null), {
    message: "exactly one of input_b64 and input_url",
  });
export type WorkerJob = z.infer<typeof workerJobSchema>;

/**
 * Section 7.1 return schema, plus load_ms / run_ms (Decision 4: model load is billed and shown
 * on its own line) and output encoding metadata for binary outputs.
 */
export const workerResultSchema = z
  .object({
    job_id: bytes32Schema,
    template_version: z.string(),
    exit_status: exitStatusSchema,
    error_code: z.string().nullable(),
    error_message: z.string().nullable().default(null),
    gpu_type: gpuTypeSchema,
    started_at: isoDateSchema,
    finished_at: isoDateSchema,
    duration_ms: z.number().int().nonnegative(),
    load_ms: z.number().int().nonnegative(),
    run_ms: z.number().int().nonnegative(),
    input_hash: bytes32Schema,
    output_hash: bytes32Schema.nullable(),
    output_inline: z.string().nullable(),
    output_encoding: z.enum(["utf8", "base64"]).nullable(),
    output_content_type: z.string().nullable(),
    output_filename: z.string().nullable(),
    /** true when the worker PUT the output to output_put_url instead of returning it inline. */
    output_uploaded: z.boolean(),
    output_bytes: z.number().int().nonnegative().nullable(),
    metrics: z.record(z.string(), z.unknown()),
  })
  .refine((r) => r.load_ms + r.run_ms === r.duration_ms, {
    message: "load_ms + run_ms must equal duration_ms",
  })
  .refine((r) => !(r.output_inline !== null && r.output_uploaded), {
    message: "output is either inline or uploaded, not both",
  });
export type WorkerResult = z.infer<typeof workerResultSchema>;
