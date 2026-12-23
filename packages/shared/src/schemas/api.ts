import { z } from "zod";
import { addressSchema, baseUnitsSchema, bytes32Schema, isoDateSchema, usdgStringSchema } from "./common.js";
import { gpuTypeSchema, templateIdSchema } from "../templates.js";

/** Inline inputs above this size must go through POST /v1/uploads. */
export const MAX_INLINE_INPUT_BYTES = 256 * 1024;

const jobInputFields = {
  template_id: z.string(),
  model: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
  max_seconds: z.number().int().positive(),
};

// ---- GET /v1/templates ----
export const templateInfoSchema = z.object({
  template_id: templateIdSchema,
  version: z.string(),
  gpu_type: gpuTypeSchema,
  price_per_sec_usdg: usdgStringSchema,
  price_per_sec_base_units: baseUnitsSchema,
  /** Flat fee added to a charged job. Absent from APIs that charge none. */
  job_fee_usdg: usdgStringSchema.optional(),
  hard_cap_sec: z.number().int(),
  min_timeout_sec: z.number().int(),
  max_input_bytes: z.number().int(),
  max_items: z.number().int(),
  models: z.array(z.string()),
  params_schema: z.record(z.string(), z.unknown()),
});
export const templatesResponseSchema = z.object({
  templates: z.array(templateInfoSchema),
  chain_id: z.number().int(),
  usdg_address: addressSchema.nullable(),
  registry_address: addressSchema.nullable(),
});

// ---- POST /v1/quote ----
export const quoteRequestSchema = z
  .object({
    ...jobInputFields,
    input: z.string().optional(),
    input_ref: z.string().optional(),
    input_size_bytes: z.number().int().nonnegative().optional(),
    item_count: z.number().int().nonnegative().optional(),
    max_usdg: usdgStringSchema.optional(),
  })
  .refine(
    (q) =>
      q.input !== undefined ||
      q.input_ref !== undefined ||
      (q.input_size_bytes !== undefined && q.item_count !== undefined),
    { message: "provide input, input_ref, or input_size_bytes + item_count" },
  );
export type QuoteRequest = z.infer<typeof quoteRequestSchema>;

export const quoteResponseSchema = z.object({
  valid: z.boolean(),
  estimated_duration_sec: z.number(),
  estimated_load_sec: z.number(),
  estimated_run_sec: z.number(),
  estimated_cost_usdg: usdgStringSchema,
  worst_case_cost_usdg: usdgStringSchema,
  effective_timeout_sec: z.number().int(),
  gpu_type: gpuTypeSchema,
  price_per_sec_usdg: usdgStringSchema,
  /** Flat fee per charged job, already included in both costs above. */
  job_fee_usdg: usdgStringSchema.optional(),
  estimate_measured: z.boolean(),
  quote_id: z.string(),
  expires_at: isoDateSchema,
});

// ---- POST /v1/uploads ----
export const uploadRequestSchema = z.object({
  template_id: z.string(),
  size_bytes: z.number().int().positive(),
  content_type: z.enum(["application/jsonl", "application/json"]).default("application/jsonl"),
});
export const uploadResponseSchema = z.object({
  input_ref: z.string(),
  upload_url: z.url(),
  expires_at: isoDateSchema,
});

// ---- POST /v1/jobs ----
export const createJobRequestSchema = z
  .object({
    ...jobInputFields,
    input: z.string().nullable().optional(),
    input_ref: z.string().nullable().optional(),
    max_usdg: usdgStringSchema,
    idempotency_key: z.uuid(),
  })
  .refine((j) => (j.input ?? null) !== null || (j.input_ref ?? null) !== null, {
    message: "provide input or input_ref",
  })
  .refine((j) => !((j.input ?? null) !== null && (j.input_ref ?? null) !== null), {
    message: "provide only one of input or input_ref",
  });
export type CreateJobRequest = z.infer<typeof createJobRequestSchema>;

export const createJobResponseSchema = z.object({
  job_id: bytes32Schema,
  status: z.literal("queued"),
  poll_url: z.string(),
  max_usdg: usdgStringSchema,
  effective_timeout_sec: z.number().int(),
  access_token: z.string(),
});

export const publicStatusSchema = z.enum(["queued", "running", "completed", "failed", "timeout"]);
export const settlementStatusSchema = z.enum(["pending", "settled", "settle_failed", "not_charged"]);
export const receiptStatusSchema = z.enum(["pending", "recorded", "failed", "not_applicable"]);

// ---- GET /v1/jobs/:job_id ----
export const jobResponseSchema = z.object({
  job_id: bytes32Schema,
  template_id: templateIdSchema,
  template_version: z.string(),
  model: z.string(),
  requester: addressSchema,
  status: publicStatusSchema,
  settlement_status: settlementStatusSchema,
  receipt_status: receiptStatusSchema,
  gpu_type: gpuTypeSchema,
  duration_sec: z.number().nullable(),
  duration_ms: z.number().int().nullable(),
  load_ms: z.number().int().nullable(),
  run_ms: z.number().int().nullable(),
  cost_usdg: usdgStringSchema.nullable(),
  cost_base_units: baseUnitsSchema.nullable(),
  /** Flat fee included in cost_usdg when the job is charged. */
  job_fee_usdg: usdgStringSchema.optional(),
  max_usdg: usdgStringSchema,
  output_inline: z.string().nullable().optional(),
  output_encoding: z.enum(["utf8", "base64"]).nullable().optional(),
  output_url: z.url().nullable().optional(),
  input_hash: bytes32Schema.nullable(),
  output_hash: bytes32Schema.nullable(),
  payment_tx: bytes32Schema.nullable(),
  receipt_tx: bytes32Schema.nullable(),
  metrics: z.record(z.string(), z.unknown()).nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  created_at: isoDateSchema,
  started_at: isoDateSchema.nullable(),
  finished_at: isoDateSchema.nullable(),
  /** While queued or running: when the job is cancelled, uncharged, if it has not finished. Null afterwards. */
  cancels_at: isoDateSchema.nullable().optional(),
});
export type JobResponse = z.infer<typeof jobResponseSchema>;

// ---- GET /v1/receipts ----
export const receiptItemSchema = z.object({
  job_id: bytes32Schema,
  template_id: z.string(),
  template_version: z.string(),
  requester: addressSchema,
  status: z.enum(["completed", "timeout"]),
  gpu_type: z.string(),
  duration_ms: z.number().int(),
  cost_usdg: usdgStringSchema,
  input_hash: bytes32Schema,
  output_hash: bytes32Schema,
  payment_tx: bytes32Schema,
  receipt_tx: bytes32Schema,
  block_number: z.number().int(),
  recorded_at: isoDateSchema,
  blockscout_url: z.url(),
});
export const receiptsQuerySchema = z.object({
  template_id: z.string().optional(),
  requester: addressSchema.optional(),
  status: z.enum(["completed", "timeout"]).optional(),
  /** Matches either the USDG payment tx or the receipt (recordReceipt) tx. */
  tx: bytes32Schema.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const receiptsResponseSchema = z.object({
  receipts: z.array(receiptItemSchema),
  next_cursor: z.string().nullable(),
});

// ---- GET /v1/stats ----
export const statsResponseSchema = z.object({
  completed_jobs: z.number().int(),
  total_gpu_seconds: z.number(),
  total_usdg_settled: usdgStringSchema,
  active_templates: z.number().int(),
});
