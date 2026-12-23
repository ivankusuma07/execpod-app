import { base64ToBytes } from "../src/services/bytes.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { hashBytes } from "@execpod/shared";
import { MAX_SETTLE_ATTEMPTS } from "../src/services/orchestrator.js";
import { TransitionError } from "../src/services/jobs.js";
import { harness, jobBody, okResult, pg, resetDb, submitPaid, TX, type Harness } from "./helpers.js";

beforeEach(resetDb);
afterAll(() => pg.end());

async function run(h: Harness) {
  const { json } = await submitPaid(h);
  const id = json.job_id as Hex;
  const job = await h.orchestrator.drive(id);
  return { id, job: job!, events: (await h.repo.events(id)).map((e) => e.toState) };
}

describe("charge policy (Section 6.3)", () => {
  it("completed: settles the metered cost, records a receipt, releases output", async () => {
    const h = harness();
    const { id, job, events } = await run(h);
    expect(events).toEqual([
      "payment_verified",
      "queued",
      "running",
      "completed",
      "settling",
      "settled",
      "receipt_recorded",
    ]);
    // ceil(12400 ms × 230 / 1000) = 2852 base units
    expect(job.costBase).toBe(2852n);
    expect(h.facilitator.settles).toHaveLength(1);
    expect(h.facilitator.settles[0]!.amount).toBe("2852");
    expect(BigInt(h.facilitator.settles[0]!.amount) <= job.maxUsdgBase).toBe(true);
    expect(job.paymentTx).toBe(TX);
    expect(job.paymentPayload).toBeNull(); // signature dropped once settled
    expect(h.relayer.records[0]).toMatchObject({
      jobId: id,
      status: 1,
      costUsdg: 2852n,
      durationMs: 12_400,
      paymentTx: TX,
    });
    expect(h.storage.objects.has(`outputs/${id}/output.jsonl`)).toBe(true);
    // the worker got the exact input bytes (inline base64), an upload URL and the effective timeout
    const spawned = h.workers.spawned[0]!;
    expect(spawned).toMatchObject({
      job_id: id,
      timeout_sec: 120,
      template_version: "batch-inference@1.0.0",
    });
    expect(hashBytes(base64ToBytes(spawned.input_b64 as string))).toBe(job.inputHash);
    expect(spawned.input_url).toBeNull();
    expect(spawned.output_put_url).toBe(
      `http://storage.test/upload/${encodeURIComponent(`outputs/${id}/worker-upload`)}`,
    );
  });

  it("timeout: charges the metered time up to the cap and records status Timeout", async () => {
    const h = harness();
    h.workers.respond((j) => ({
      kind: "done",
      result: okResult(j, { exit_status: "timeout", duration_ms: 115_000, load_ms: 5_000, run_ms: 110_000 }),
    }));
    const { job } = await run(h);
    expect(job.state).toBe("receipt_recorded");
    expect(job.exitStatus).toBe("timeout");
    expect(job.costBase).toBe(26_450n); // 115 s × 230
    expect(h.relayer.records[0]!.status).toBe(2);
  });

  it("caps the charge at the signed ceiling even if the worker over-reports", async () => {
    const h = harness();
    h.workers.respond((j) => ({
      kind: "done",
      result: okResult(j, { duration_ms: 99_000_000, load_ms: 0, run_ms: 99_000_000 }),
    }));
    const { job } = await run(h);
    expect(job.costBase).toBe(500_000n);
    expect(h.facilitator.settles[0]!.amount).toBe("500000");
  });

  it("failed_infra from the worker: $0, no settlement call, no receipt", async () => {
    const h = harness();
    h.workers.respond((j) => ({
      kind: "done",
      result: okResult(j, {
        exit_status: "failed_infra",
        error_code: "WORKER_ERROR",
        output_hash: null,
        output_inline: null,
        output_encoding: null,
      }),
    }));
    const { job, events } = await run(h);
    expect(events.slice(-3)).toEqual(["failed_infra", "settling", "not_charged"]);
    expect(job.costBase).toBe(0n);
    expect(h.facilitator.settle).not.toHaveBeenCalled();
    expect(h.relayer.record).not.toHaveBeenCalled();
  });

  it("worker error / preemption: $0", async () => {
    const h = harness();
    h.workers.respond(() => ({ kind: "error", error: "TIMED_OUT", retryable: false }));
    const { job } = await run(h);
    expect(job).toMatchObject({ state: "not_charged", errorCode: "WORKER_TIMED_OUT" });
    expect(h.facilitator.settle).not.toHaveBeenCalled();
  });

  it("failed_user: $0", async () => {
    const h = harness();
    h.workers.respond((j) => ({
      kind: "done",
      result: okResult(j, {
        exit_status: "failed_user",
        error_code: "PROMPT_TOO_LONG",
        output_hash: null,
        output_inline: null,
        output_encoding: null,
      }),
    }));
    const { job } = await run(h);
    expect(job).toMatchObject({ state: "not_charged", errorCode: "PROMPT_TOO_LONG", costBase: 0n });
    expect(h.facilitator.settle).not.toHaveBeenCalled();
  });

  it("spawn failure: $0", async () => {
    const h = harness();
    h.workers.spawn = async () => {
      throw new Error("runpod down");
    };
    const { job } = await run(h);
    expect(job).toMatchObject({ state: "not_charged", errorCode: "SPAWN_FAILED" });
  });

  it.each([
    [
      "schema-invalid result",
      (j: Record<string, unknown>) => ({ ...okResult(j), duration_ms: -1 }),
      "INVALID_WORKER_RESULT",
    ],
    [
      "wrong job id",
      (j: Record<string, unknown>) => okResult(j, { job_id: "0x" + "11".repeat(32) }),
      "WORKER_RESULT_MISMATCH",
    ],
    [
      "wrong input hash",
      (j: Record<string, unknown>) => okResult(j, { input_hash: "0x" + "22".repeat(32) }),
      "INPUT_HASH_MISMATCH",
    ],
    [
      "output hash mismatch",
      (j: Record<string, unknown>) => okResult(j, { output_hash: "0x" + "33".repeat(32) }),
      "OUTPUT_HASH_MISMATCH",
    ],
  ])("untrusted worker results are infra failures: %s", async (_n, make, code) => {
    const h = harness();
    h.workers.respond((j) => ({ kind: "done", result: make(j) }));
    const { job } = await run(h);
    expect(job).toMatchObject({ state: "not_charged", errorCode: code });
    expect(h.facilitator.settle).not.toHaveBeenCalled();
  });

  it("copies large outputs the worker uploaded and deletes the upload", async () => {
    const h = harness();
    const big = new Uint8Array(5 * 1024 * 1024).fill(7);
    h.workers.respond((j) => {
      h.storage.objects.set(`outputs/${j.job_id}/worker-upload`, big); // the worker PUT it
      return {
        kind: "done",
        result: okResult(j, {
          output_inline: null,
          output_encoding: null,
          output_uploaded: true,
          output_filename: "embeddings.npy",
          output_content_type: "application/octet-stream",
          output_hash: hashBytes(big),
          output_bytes: big.length,
        }),
      };
    });
    const { id, job } = await run(h);
    expect(job.state).toBe("receipt_recorded");
    expect(h.storage.objects.get(`outputs/${id}/embeddings.npy`)?.length).toBe(big.length);
    expect(h.storage.objects.has(`outputs/${id}/worker-upload`)).toBe(false);
  });
});

describe("settlement and receipt retries", () => {
  it("retries a failed settle, then succeeds", async () => {
    const h = harness();
    let calls = 0;
    h.facilitator.setSettle((r) =>
      ++calls === 1
        ? { success: false, errorReason: "transaction_reverted", transaction: "", network: r.network }
        : { success: true, transaction: TX, network: r.network, amount: r.amount },
    );
    const { id, job } = await run(h);
    expect(job.state).toBe("settle_failed"); // waiting for backoff
    await h.repo.patch(id, "settle_failed", { nextAttemptAt: null });
    const done = await h.orchestrator.drive(id);
    expect(done!.state).toBe("receipt_recorded");
    expect(h.facilitator.settles).toHaveLength(2);
  });

  it(`stops after ${MAX_SETTLE_ATTEMPTS} settle attempts`, async () => {
    const h = harness();
    h.facilitator.setSettle((r) => ({
      success: false,
      errorReason: "boom",
      transaction: "",
      network: r.network,
    }));
    const { id } = await run(h);
    for (let i = 0; i < 5; i++) {
      await h.repo.patch(id, "settle_failed", { nextAttemptAt: null });
      await h.orchestrator.drive(id);
    }
    const job = await h.repo.get(id);
    expect(job).toMatchObject({ state: "settle_failed", attempts: MAX_SETTLE_ATTEMPTS });
    expect(h.facilitator.settles).toHaveLength(MAX_SETTLE_ATTEMPTS);
  });

  it("keeps a settled job pending when the relayer fails, then records it", async () => {
    const h = harness();
    let fail = true;
    h.relayer.record = async () => {
      if (fail) throw new Error("out of gas");
      return { tx: ("0x" + "ef".repeat(32)) as Hex, alreadyRecorded: false };
    };
    const { id, job } = await run(h);
    expect(job.state).toBe("receipt_failed");
    fail = false;
    await h.repo.patch(id, "receipt_failed", { nextAttemptAt: null });
    expect((await h.orchestrator.drive(id))!.state).toBe("receipt_recorded");
  });

  it("gives up on the worker before the Permit2 deadline and charges $0", async () => {
    let t = Math.floor(Date.now() / 1000);
    const h = harness();
    (h.orchestrator as unknown as { now: () => number }).now = () => t;
    h.workers.respond(() => ({ kind: "pending", started: true }));
    const { json } = await submitPaid(h);
    const id = json.job_id as Hex;
    await h.orchestrator.drive(id, 3);
    expect((await h.repo.get(id))!.state).toBe("running");
    t += 2 * 3600;
    const job = await h.orchestrator.drive(id);
    expect(job).toMatchObject({ state: "not_charged", errorCode: "WORKER_DEADLINE_EXCEEDED" });
    expect(h.workers.cancel).toHaveBeenCalled();
  });
});

describe("flat job fee", () => {
  const FEE = 15_000n;

  it("is quoted, added once to a completed job, and shown on it", async () => {
    const h = harness({ minJobFeeBase: FEE });
    const quote = (await (
      await h.app.request("/v1/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          template_id: "batch-inference",
          model: "Qwen/Qwen2.5-7B-Instruct",
          max_seconds: 120,
          input: '{"id":"1","prompt":"hi"}',
        }),
      })
    ).json()) as { job_fee_usdg: string; worst_case_cost_usdg: string };
    expect(quote).toMatchObject({ job_fee_usdg: "0.015", worst_case_cost_usdg: "0.0426" }); // 120 s × 230 + fee

    const { id, job } = await run(h);
    expect(job.costBase).toBe(2852n + FEE);
    expect(h.relayer.records[0]).toMatchObject({ costUsdg: 2852n + FEE });
    const view = await (await h.app.request(`/v1/jobs/${id}`)).json();
    expect(view).toMatchObject({ cost_usdg: "0.017852", job_fee_usdg: "0.015" });
  });

  it("is not charged when the job fails", async () => {
    const h = harness({ minJobFeeBase: FEE });
    h.workers.respond(() => ({ kind: "error", error: "FAILED", retryable: false }));
    const { job } = await run(h);
    expect(job).toMatchObject({ state: "not_charged", costBase: 0n });
    expect(h.facilitator.settles).toHaveLength(0);
  });

  it("never takes a job above the signed ceiling", async () => {
    const h = harness({ minJobFeeBase: FEE });
    const { json } = await submitPaid(h, jobBody({ max_usdg: "0.03" })); // 0.015 left buys 65 s
    expect(json.effective_timeout_sec).toBe(65);
    const id = json.job_id as Hex;
    h.workers.respond((j) => ({
      kind: "done",
      result: okResult(j, { exit_status: "timeout", duration_ms: 90_000, load_ms: 5_000, run_ms: 85_000 }),
    }));
    expect((await h.orchestrator.drive(id))!.costBase).toBe(30_000n);
  });
});

describe("waiting for a GPU", () => {
  it("stays queued until a worker picks the job up, then runs and settles", async () => {
    const h = harness();
    const { json } = await submitPaid(h);
    const id = json.job_id as Hex;
    h.workers.respond(() => ({ kind: "pending", started: false }));
    for (let i = 0; i < 2; i++) expect((await h.orchestrator.drive(id))!.state).toBe("queued");
    h.workers.respond(() => ({ kind: "pending", started: true }));
    expect((await h.orchestrator.drive(id))!.state).toBe("running");
    h.workers.respond((j) => ({ kind: "done", result: okResult(j) }));
    expect((await h.orchestrator.drive(id))!.state).toBe("receipt_recorded");
  });

  it("a job no worker ever picks up is given up on and charged $0", async () => {
    let t = Math.floor(Date.now() / 1000);
    const h = harness();
    (h.orchestrator as unknown as { now: () => number }).now = () => t;
    h.workers.respond(() => ({ kind: "pending", started: false }));
    const { json } = await submitPaid(h);
    const id = json.job_id as Hex;
    expect((await h.orchestrator.drive(id))!.state).toBe("queued");
    const view = async () =>
      (await (await h.app.request(`/v1/jobs/${id}`)).json()) as { cancels_at: string | null };
    // The time shown to the user is the time it really happens: still queued a second before.
    const cancelsAt = Date.parse((await view()).cancels_at!) / 1000;
    expect(cancelsAt).toBeGreaterThan(t);
    t = cancelsAt - 1;
    expect((await h.orchestrator.drive(id))!.state).toBe("queued");
    expect(h.workers.cancel).not.toHaveBeenCalled();
    t = cancelsAt;
    const job = await h.orchestrator.drive(id);
    expect(job).toMatchObject({ state: "not_charged", errorCode: "WORKER_DEADLINE_EXCEEDED" });
    expect(h.facilitator.settles).toHaveLength(0);
    expect(h.workers.cancel).toHaveBeenCalled();
    expect((await view()).cancels_at).toBeNull();
  });
});

describe("state machine guard", () => {
  it("refuses illegal transitions", async () => {
    const h = harness();
    const { json } = await submitPaid(h);
    const id = json.job_id as Hex;
    await expect(h.repo.transition(id, "payment_verified", "settled")).rejects.toBeInstanceOf(
      TransitionError,
    );
    await expect(h.repo.transition(id, "queued", "running")).rejects.toBeInstanceOf(TransitionError); // stale from
  });
});
