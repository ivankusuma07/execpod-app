import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { Hex } from "viem";
import { receiptsResponseSchema, statsResponseSchema, templateIdHash } from "@execpod/shared";
import { receiptsIndex } from "../src/db/schema.js";
import { redisRateLimiter } from "../src/lib/redis.js";
import { db, harness, pg, resetDb, readJson } from "./helpers.js";

beforeEach(resetDb);
afterAll(() => pg.end());

const h32 = (n: number) => ("0x" + n.toString(16).padStart(64, "0")) as Hex;
const REQ_A = "0x1111111111111111111111111111111111111111" as Hex;

async function seed(n: number) {
  for (let i = 1; i <= n; i++) {
    await db.insert(receiptsIndex).values({
      jobId: h32(i),
      chainId: 46630,
      blockNumber: BigInt(100 + Math.floor(i / 2)),
      logIndex: i % 2,
      txHash: h32(1000 + i),
      requester: i % 3 === 0 ? REQ_A : (("0x" + "22".repeat(20)) as Hex),
      templateIdHash: templateIdHash(i % 2 ? "batch-inference@1.0.0" : "embedding@1.0.0"),
      status: i === 5 ? 2 : 1,
      inputHash: h32(2000 + i),
      outputHash: h32(3000 + i),
      paymentTx: h32(4000 + i),
      durationMs: 1000 * i,
      costBase: BigInt(227 * i),
      gpuType: "AMPERE_24",
      recordedAt: new Date(1_700_000_000_000 + i * 1000),
    });
  }
}

describe("receipts and stats (from indexed events)", () => {
  it("paginates newest first with a cursor", async () => {
    await seed(7);
    const h = harness();
    const p1 = receiptsResponseSchema.parse(await readJson(h.app.request("/v1/receipts?limit=3")));
    expect(p1.receipts.map((r) => r.job_id)).toEqual([h32(7), h32(6), h32(5)]);
    expect(p1.receipts[2]!.status).toBe("timeout");
    const p2 = receiptsResponseSchema.parse(
      await readJson(h.app.request(`/v1/receipts?limit=3&cursor=${p1.next_cursor}`)),
    );
    expect(p2.receipts.map((r) => r.job_id)).toEqual([h32(4), h32(3), h32(2)]);
    const p3 = receiptsResponseSchema.parse(
      await readJson(h.app.request(`/v1/receipts?limit=3&cursor=${p2.next_cursor}`)),
    );
    expect(p3.receipts.map((r) => r.job_id)).toEqual([h32(1)]);
    expect(p3.next_cursor).toBeNull();
    expect(p1.receipts[0]!.blockscout_url).toBe(
      `https://explorer.testnet.chain.robinhood.com/tx/${h32(1007)}`,
    );
  });

  it("filters by template and requester", async () => {
    await seed(6);
    const h = harness();
    const byTpl = await readJson(h.app.request("/v1/receipts?template_id=embedding"));
    expect(byTpl.receipts.every((r: { template_id: string }) => r.template_id === "embedding")).toBe(true);
    expect(byTpl.receipts).toHaveLength(3);
    const byReq = await readJson(h.app.request(`/v1/receipts?requester=${REQ_A}`));
    expect(byReq.receipts.map((r: { job_id: string }) => r.job_id)).toEqual([h32(6), h32(3)]);
    expect((await h.app.request("/v1/receipts?limit=500")).status).toBe(400);
  });

  it("filters by status and by payment or receipt tx", async () => {
    await seed(6);
    const h = harness();
    const timeouts = await readJson(h.app.request("/v1/receipts?status=timeout"));
    expect(timeouts.receipts.map((r: { job_id: string }) => r.job_id)).toEqual([h32(5)]);
    const done = await readJson(h.app.request("/v1/receipts?status=completed"));
    expect(done.receipts).toHaveLength(5);
    const byPayment = await readJson(h.app.request(`/v1/receipts?tx=${h32(4003)}`));
    expect(byPayment.receipts.map((r: { job_id: string }) => r.job_id)).toEqual([h32(3)]);
    const upper = `0x${h32(1004).slice(2).toUpperCase()}`;
    const byReceiptTx = await readJson(h.app.request(`/v1/receipts?tx=${upper}`));
    expect(byReceiptTx.receipts.map((r: { job_id: string }) => r.job_id)).toEqual([h32(4)]);
    expect((await h.app.request("/v1/receipts?status=failed")).status).toBe(400);
    expect((await h.app.request("/v1/receipts?tx=0x1234")).status).toBe(400);
  });

  it("serves the OpenAPI 3.1 document generated from the Zod schemas", async () => {
    const h = harness();
    const doc = await readJson(h.app.request("/v1/openapi.json"));
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(["/v1/templates", "/v1/quote", "/v1/jobs", "/v1/jobs/{job_id}", "/v1/receipts"]),
    );
    const params = doc.paths["/v1/receipts"].get.parameters.map((p: { name: string }) => p.name);
    expect(params).toEqual(expect.arrayContaining(["template_id", "requester", "status", "tx", "cursor"]));
    expect(doc.paths["/v1/jobs"].post.responses).toHaveProperty("402");
  });

  it("returns one receipt or 404", async () => {
    await seed(2);
    const h = harness();
    expect((await readJson(h.app.request(`/v1/receipts/${h32(2)}`))).cost_usdg).toBe("0.000454");
    expect((await h.app.request(`/v1/receipts/${h32(9)}`)).status).toBe(404);
  });

  it("computes stats from the index; zero when empty", async () => {
    const h = harness();
    expect(statsResponseSchema.parse(await readJson(h.app.request("/v1/stats")))).toEqual({
      completed_jobs: 0,
      total_gpu_seconds: 0,
      total_usdg_settled: "0",
      active_templates: 3,
    });
    await seed(4);
    expect(await readJson(h.app.request("/v1/stats"))).toEqual({
      completed_jobs: 4,
      total_gpu_seconds: 10,
      total_usdg_settled: "0.00227",
      active_templates: 3,
    });
  });
});

describe("redis rate limiter", () => {
  it("enforces a sliding window and exclusive locks", async () => {
    const rl = redisRateLimiter(inject("redisUrl"));
    const key = `t-${Date.now()}`;
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await rl.hit(key, 3, 60_000));
    expect(results).toEqual([true, true, true, false]);
    const release = await rl.lock(key, 5_000);
    expect(release).toBeTypeOf("function");
    expect(await rl.lock(key, 5_000)).toBeNull();
    await release!();
    expect(await rl.lock(key, 5_000)).toBeTypeOf("function");
    await rl.close();
  });

  it("free endpoints return 429 past 60/min per IP", async () => {
    const h = harness();
    let last = 200;
    for (let i = 0; i < 61; i++)
      last = (await h.app.request("/v1/templates", { headers: { "x-forwarded-for": "9.9.9.9" } })).status;
    expect(last).toBe(429);
    expect((await h.app.request("/v1/templates", { headers: { "x-forwarded-for": "8.8.8.8" } })).status).toBe(
      200,
    );
  });
});
