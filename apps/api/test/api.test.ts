import { decodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { apiErrorSchema, quoteResponseSchema, templatesResponseSchema } from "@execpod/shared";
import {
  harness,
  jobBody,
  newWallet,
  pg,
  post,
  resetDb,
  signPayment,
  submitPaid,
  readJson,
} from "./helpers.js";

beforeEach(resetDb);
afterAll(() => pg.end());

describe("free endpoints", () => {
  it("lists templates with prices from the shared spec", async () => {
    const h = harness();
    const r = await h.app.request("/v1/templates");
    const body = templatesResponseSchema.parse(await readJson(r));
    const bi = body.templates.find((t) => t.template_id === "batch-inference")!;
    expect(bi.price_per_sec_base_units).toBe("230");
    expect(bi.models).toEqual(["Qwen/Qwen2.5-7B-Instruct"]);
    expect(body.chain_id).toBe(46630);
  });

  it("quotes with estimate, worst case and load/run split", async () => {
    const h = harness();
    const r = await post(h, "/v1/quote", { ...jobBody(), max_usdg: "0.50" });
    expect(r.status).toBe(200);
    const q = quoteResponseSchema.parse(await readJson(r));
    expect(q.effective_timeout_sec).toBe(120);
    expect(q.worst_case_cost_usdg).toBe("0.0276"); // 120 s × 230
    expect(q.estimate_measured).toBe(true); // templates.json quote coefficients come from bench.py
  });

  it.each([
    [{ template_id: "mine-crypto" }, 400, "UNKNOWN_TEMPLATE"],
    [{ model: "meta-llama/whatever" }, 400, "MODEL_NOT_ALLOWED"],
    [{ params: { max_tokens: 5000 } }, 400, "PARAM_OUT_OF_RANGE"],
    [{ max_usdg: "0.001" }, 400, "MAX_USDG_TOO_LOW"],
    [{ input: "not json" }, 400, "INVALID_REQUEST"],
    [{ input: "x".repeat(300_000) }, 413, "INPUT_TOO_LARGE"],
    [{ max_seconds: 5 }, 400, "PARAM_OUT_OF_RANGE"],
  ])("rejects bad requests before any 402: %o", async (over, status, code) => {
    const h = harness();
    for (const path of ["/v1/quote", "/v1/jobs"]) {
      const r = await post(h, path, jobBody(over));
      expect(r.status, path).toBe(status);
      expect(apiErrorSchema.parse(await readJson(r)).error.code).toBe(code);
    }
  });

  it("creates pre-signed uploads within the template cap", async () => {
    const h = harness();
    const ok = await post(h, "/v1/uploads", {
      template_id: "embedding",
      size_bytes: 1_000_000,
      content_type: "application/json",
    });
    expect(ok.status).toBe(200);
    expect(await readJson(ok)).toMatchObject({ input_ref: expect.stringMatching(/^uploads\//) });
    const big = await post(h, "/v1/uploads", { template_id: "batch-inference", size_bytes: 3_000_000 });
    expect(big.status).toBe(413);
  });
});

describe("POST /v1/jobs x402 upto", () => {
  it("returns 402 with upto requirements for the ceiling", async () => {
    const h = harness();
    const r = await post(h, "/v1/jobs", jobBody());
    expect(r.status).toBe(402);
    const body = (await readJson(r)) as PaymentRequired;
    const header = decodePaymentRequiredHeader(r.headers.get("PAYMENT-REQUIRED")!);
    expect(header).toEqual(body);
    const req = body.accepts[0]!;
    expect(req).toMatchObject({
      scheme: "upto",
      network: "eip155:46630",
      amount: "500000",
      payTo: "0x2000000000000000000000000000000000000002",
      maxTimeoutSeconds: 120 + 600 + 300,
    });
    expect(req.extra).toMatchObject({
      name: "Global Dollar",
      version: "1",
      facilitatorAddress: expect.any(String),
    });
    expect(h.facilitator.verify).not.toHaveBeenCalled();
  });

  it("accepts a signed payment and queues the job", async () => {
    const h = harness();
    const { res, json, account } = await submitPaid(h);
    expect(res.status).toBe(202);
    expect(json).toMatchObject({ status: "queued", max_usdg: "0.5", effective_timeout_sec: 120 });
    expect(json.access_token).toMatch(/^epat_/);
    const job = await h.repo.get(json.job_id as `0x${string}`);
    expect(job).toMatchObject({ state: "payment_verified", requester: account.address.toLowerCase() });
    expect(h.kicked).toEqual([json.job_id]);
    expect(h.facilitator.verify).toHaveBeenCalledOnce();
  });

  it("is idempotent per wallet + key (no second verify, same job)", async () => {
    const h = harness();
    const first = await submitPaid(h);
    const again = await post(h, "/v1/jobs", first.body, { "payment-signature": first.header });
    expect(again.status).toBe(202);
    expect((await readJson(again)).job_id).toBe(first.json.job_id);
    expect(h.facilitator.verify).toHaveBeenCalledOnce();
  });

  it("rejects a payment issued for a different request body", async () => {
    const h = harness();
    const body = jobBody();
    const r402 = await post(h, "/v1/jobs", body);
    const header = await signPayment(newWallet(), (await r402.json()) as PaymentRequired);
    const r = await post(h, "/v1/jobs", { ...body, max_seconds: 60 }, { "payment-signature": header });
    expect(r.status).toBe(402);
    expect((await readJson(r)).error.code).toBe("PAYMENT_INVALID");
    expect(h.facilitator.verify).not.toHaveBeenCalled();
  });

  it("rejects a forged quote (tampered price)", async () => {
    const h = harness();
    const body = jobBody();
    const pr = (await (await post(h, "/v1/jobs", body)).json()) as PaymentRequired;
    (pr.accepts[0]!.extra as { execpod: { price_per_sec_base: string } }).execpod.price_per_sec_base = "1";
    const header = await signPayment(newWallet(), pr);
    const r = await post(h, "/v1/jobs", body, { "payment-signature": header });
    expect((await readJson(r)).error.code).toBe("PAYMENT_INVALID");
  });

  it("maps a missing Permit2 allowance to 412", async () => {
    const h = harness();
    h.facilitator.setVerify({ isValid: false, invalidReason: "permit2_allowance_required" });
    const { res, json } = await submitPaid(h);
    expect(res.status).toBe(412);
    expect((json.error as { code: string }).code).toBe("PERMIT2_ALLOWANCE_REQUIRED");
  });

  it("maps insufficient balance to INSUFFICIENT_USDG", async () => {
    const h = harness();
    h.facilitator.setVerify({ isValid: false, invalidReason: "permit2_insufficient_balance" });
    const { json } = await submitPaid(h);
    expect((json.error as { code: string }).code).toBe("INSUFFICIENT_USDG");
  });

  it("returns 503 before any payment when disabled or at capacity", async () => {
    const off = harness({ jobsEnabled: false });
    expect((await post(off, "/v1/jobs", jobBody())).status).toBe(503);
    const full = harness({ maxConcurrency: 1 });
    await submitPaid(full);
    const r = await post(full, "/v1/jobs", jobBody());
    expect(r.status).toBe(503);
    expect((await readJson(r)).error.code).toBe("CAPACITY_UNAVAILABLE");
  });

  it("limits a wallet to 3 concurrent jobs", async () => {
    const h = harness();
    const wallet = newWallet();
    for (let i = 0; i < 3; i++) expect((await submitPaid(h, jobBody(), wallet)).res.status).toBe(202);
    const fourth = await submitPaid(h, jobBody(), wallet);
    expect(fourth.res.status).toBe(429);
  });
});

describe("GET /v1/jobs/:id output access", () => {
  it("hides outputs without the access token or a requester signature", async () => {
    const h = harness();
    const { json, account } = await submitPaid(h);
    const id = json.job_id as `0x${string}`;
    await h.orchestrator.drive(id);

    const anon = await readJson(h.app.request(`/v1/jobs/${id}`));
    expect(anon).toMatchObject({ status: "completed", settlement_status: "settled", cost_usdg: "0.002852" });
    expect(anon.output_url).toBeUndefined();

    const withToken = await readJson(
      h.app.request(`/v1/jobs/${id}`, { headers: { authorization: `Bearer ${json.access_token}` } }),
    );
    expect(withToken.output_url).toMatch(/^http:\/\/storage\.test\/get\//);

    const ts = Math.floor(Date.now() / 1000);
    const signature = await account.signMessage({ message: `ExecPod output access ${id} ${ts}` });
    const signed = await readJson(
      h.app.request(`/v1/jobs/${id}`, {
        headers: { "x-execpod-signature": signature, "x-execpod-timestamp": String(ts) },
      }),
    );
    expect(signed.output_url).toBeTruthy();

    const other = await newWallet().signMessage({ message: `ExecPod output access ${id} ${ts}` });
    const forged = await readJson(
      h.app.request(`/v1/jobs/${id}`, {
        headers: { "x-execpod-signature": other, "x-execpod-timestamp": String(ts) },
      }),
    );
    expect(forged.output_url).toBeUndefined();
  });

  it("404s unknown jobs", async () => {
    const h = harness();
    expect((await h.app.request(`/v1/jobs/0x${"00".repeat(32)}`)).status).toBe(404);
    expect((await h.app.request(`/v1/jobs/nope`)).status).toBe(404);
  });
});
