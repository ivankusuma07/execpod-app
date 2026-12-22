import { describe, expect, it } from "vitest";
import { createJobRequestSchema, ExecPodError, workerResultSchema } from "../src/index.js";

const h = "0x" + "ab".repeat(32);

describe("schemas", () => {
  it("validates job requests", () => {
    const ok = {
      template_id: "batch-inference",
      model: "Qwen/Qwen2.5-7B-Instruct",
      input: '{"id":"1","prompt":"hi"}',
      max_usdg: "0.50",
      max_seconds: 120,
      idempotency_key: "3f1c2b8e-5d4a-4f6b-9c1e-2a7d8e9f0b1c",
    };
    expect(createJobRequestSchema.safeParse(ok).success).toBe(true);
    expect(createJobRequestSchema.safeParse({ ...ok, max_usdg: "0.1234567" }).success).toBe(false);
    expect(createJobRequestSchema.safeParse({ ...ok, input: null }).success).toBe(false);
    expect(createJobRequestSchema.safeParse({ ...ok, input_ref: "x" }).success).toBe(false);
  });

  it("validates worker results and the load/run split", () => {
    const r = {
      job_id: h,
      template_version: "batch-inference@1.0.0",
      exit_status: "completed",
      error_code: null,
      gpu_type: "L4",
      started_at: "2026-12-21T12:00:00.123Z",
      finished_at: "2026-12-21T12:00:12.523Z",
      duration_ms: 12400,
      load_ms: 400,
      run_ms: 12000,
      input_hash: h,
      output_hash: h,
      output_inline: "{}",
      output_encoding: "utf8",
      output_content_type: "application/jsonl",
      output_filename: "output.jsonl",
      output_volume_path: null,
      output_bytes: 2,
      metrics: {},
    };
    expect(workerResultSchema.safeParse(r).success).toBe(true);
    expect(workerResultSchema.safeParse({ ...r, run_ms: 1 }).success).toBe(false);
    expect(workerResultSchema.safeParse({ ...r, output_volume_path: "/outputs/x" }).success).toBe(false);
  });

  it("maps error codes to HTTP status", () => {
    const e = new ExecPodError("PERMIT2_ALLOWANCE_REQUIRED", "approve Permit2");
    expect(e.status).toBe(412);
    expect(e.toJSON()).toEqual({
      error: { code: "PERMIT2_ALLOWANCE_REQUIRED", message: "approve Permit2", details: {} },
    });
  });
});
