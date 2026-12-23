import { describe, expect, it } from "vitest";
import { runpodWorkers } from "../src/lib/workers.js";

type Call = { url: string; method: string; auth: string | null; body: unknown };

function fakeRunpod(statuses: Array<{ status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      auth: new Headers(init.headers).get("authorization"),
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    if (url.endsWith("/run")) return Response.json({ id: "job-abc-1", status: "IN_QUEUE" });
    if (url.includes("/cancel/")) return Response.json({});
    const next = statuses.shift() ?? { status: 200, body: { status: "IN_PROGRESS" } };
    return next.body === undefined
      ? new Response(null, { status: next.status })
      : Response.json(next.body, { status: next.status });
  }) as typeof globalThis.fetch;
  const workers = runpodWorkers({
    apiKey: "rp_test_key",
    endpoints: { embedding: "ep4embed01" },
    fetch,
    sleep: async () => {},
  });
  return { calls, workers };
}

const job = { job_id: "0x" + "11".repeat(32), timeout_sec: 120, input_b64: "e30=" };

describe("runpodWorkers", () => {
  it("submits to the template's endpoint with a bearer key and an execution timeout", async () => {
    const { calls, workers } = fakeRunpod([]);
    const id = await workers.spawn("embedding", job);
    expect(id).toBe("ep4embed01:job-abc-1");
    expect(calls[0]).toMatchObject({
      url: "https://api.runpod.ai/v2/ep4embed01/run",
      method: "POST",
      auth: "Bearer rp_test_key",
      body: { input: job, policy: { executionTimeout: (120 + 300) * 1000 } },
    });
  });

  it("refuses templates without an endpoint, and runs without a key", async () => {
    const { workers } = fakeRunpod([]);
    await expect(workers.spawn("batch-inference", job)).rejects.toThrow(/no Runpod endpoint/);
    const noKey = runpodWorkers({ endpoints: { embedding: "ep4embed01" } });
    await expect(noKey.spawn("embedding", job)).rejects.toThrow(/RUNPOD_API_KEY/);
  });

  it("maps Runpod job states to outcomes", async () => {
    const cases: Array<[{ status: number; body?: unknown }, unknown]> = [
      [
        { status: 200, body: { status: "COMPLETED", output: { ok: 1 } } },
        { kind: "done", result: { ok: 1 } },
      ],
      [
        { status: 200, body: { status: "FAILED" } },
        { kind: "error", error: "FAILED", retryable: false },
      ],
      [
        { status: 200, body: { status: "TIMED_OUT" } },
        { kind: "error", error: "TIMED_OUT", retryable: false },
      ],
      [
        { status: 200, body: { status: "CANCELLED" } },
        { kind: "error", error: "CANCELLED", retryable: false },
      ],
      [{ status: 404 }, { kind: "error", error: "NOT_FOUND", retryable: false }],
      [
        { status: 200, body: { status: "IN_QUEUE" } },
        { kind: "pending", started: false },
      ],
      [
        { status: 200, body: { status: "IN_PROGRESS" } },
        { kind: "pending", started: true },
      ],
      [
        { status: 502, body: { error: "bad gateway" } },
        { kind: "pending", started: false },
      ],
    ];
    for (const [res, want] of cases) {
      const { workers } = fakeRunpod([res]);
      expect(await workers.poll("ep4embed01:job-abc-1", 0)).toEqual(want);
    }
  });

  it("keeps polling until the job finishes within the wait", async () => {
    const { calls, workers } = fakeRunpod([
      { status: 200, body: { status: "IN_QUEUE" } },
      { status: 200, body: { status: "IN_PROGRESS" } },
      { status: 200, body: { status: "COMPLETED", output: "r" } },
    ]);
    expect(await workers.poll("ep4embed01:job-abc-1", 60_000)).toEqual({ kind: "done", result: "r" });
    expect(calls.map((c) => c.url)).toEqual(
      Array(3).fill("https://api.runpod.ai/v2/ep4embed01/status/job-abc-1"),
    );
  });

  it("untilStarted returns as soon as a worker picks the job up", async () => {
    const { calls, workers } = fakeRunpod([
      { status: 200, body: { status: "IN_QUEUE" } },
      { status: 200, body: { status: "IN_PROGRESS" } },
      { status: 200, body: { status: "COMPLETED", output: "r" } },
    ]);
    expect(await workers.poll("ep4embed01:job-abc-1", 60_000, { untilStarted: true })).toEqual({
      kind: "pending",
      started: true,
    });
    expect(calls).toHaveLength(2);
  });

  it("rejects malformed call ids instead of building URLs from them", async () => {
    const { calls, workers } = fakeRunpod([]);
    for (const bad of ["no-colon", "ep:../../x", "EP:job", "a:b:c"]) {
      await expect(workers.poll(bad, 0)).rejects.toThrow(/invalid worker call id/);
    }
    expect(calls).toHaveLength(0);
  });

  it("cancels on the endpoint the job was submitted to", async () => {
    const { calls, workers } = fakeRunpod([]);
    await workers.cancel("ep4embed01:job-abc-1");
    expect(calls[0]).toMatchObject({
      url: "https://api.runpod.ai/v2/ep4embed01/cancel/job-abc-1",
      method: "POST",
    });
  });
});
