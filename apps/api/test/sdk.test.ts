/** The published SDK against the real API app (Postgres, Redis-free limiter, fake worker/facilitator). */
import type { Hex } from "viem";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ExecPodApiError, ExecPodClient } from "@execpod/sdk";
import { harness, jobBody, newWallet, pg, resetDb, USDG } from "./helpers.js";

beforeEach(resetDb);
afterAll(() => pg.end());

function sdk(h: ReturnType<typeof harness>, account = newWallet()) {
  const client = new ExecPodClient({
    apiBaseUrl: "http://api.test",
    chainId: 46630,
    account,
    fetch: ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      // Pre-signed URLs of the in-memory storage are served from its object map.
      const get = url.match(/^http:\/\/storage\.test\/get\/(.+)$/);
      if (get) {
        const obj = h.storage.objects.get(decodeURIComponent(get[1]!));
        return Promise.resolve(obj ? new Response(obj) : new Response(null, { status: 404 }));
      }
      return h.app.request(url, init);
    }) as typeof fetch,
  });
  return { client, account };
}

const { template_id, model, params, input, max_seconds } = jobBody();
const args = { templateId: template_id, model, params, input, maxSeconds: max_seconds, maxUsdg: "0.50" };

describe("SDK ↔ API", () => {
  it("lists templates and quotes without a wallet", async () => {
    const h = harness();
    const c = new ExecPodClient({
      apiBaseUrl: "http://api.test",
      fetch: ((u: string, i?: RequestInit) => h.app.request(u, i)) as typeof fetch,
    });
    const t = await c.listTemplates();
    expect(t.templates.map((x) => x.template_id).sort()).toEqual([
      "batch-inference",
      "embedding",
      "light-finetune",
    ]);
    expect(t.usdg_address?.toLowerCase()).toBe(USDG.toLowerCase());
    const q = await c.quote(args);
    expect(q).toMatchObject({ valid: true, gpu_type: "AMPERE_24", effective_timeout_sec: 120 });
  });

  it("run → settle → waitForJob → verified output", async () => {
    const h = harness();
    const { client } = sdk(h);
    const created = await client.run(args);
    expect(created).toMatchObject({ status: "queued", max_usdg: "0.5" });
    await h.orchestrator.drive(created.job_id as Hex);
    const job = await client.waitForJob(created.job_id, {
      accessToken: created.access_token,
      intervalMs: 10,
    });
    expect(job).toMatchObject({ status: "completed", settlement_status: "settled", cost_base_units: "2852" });
    const out = await client.getOutput(job);
    expect(new TextDecoder().decode(out!)).toContain("q1");
    expect(h.facilitator.settles[0]!.amount).toBe("2852");
  });

  it("reads private output with an EIP-191 signature from the requester only", async () => {
    const h = harness();
    const { client, account } = sdk(h);
    const created = await client.run(args);
    await h.orchestrator.drive(created.job_id as Hex);
    expect((await client.getJob(created.job_id)).output_url).toBeTruthy(); // signed by the requester
    const stranger = sdk(h).client;
    const seen = await stranger.getJob(created.job_id);
    expect(seen.output_url ?? null).toBeNull();
    expect(seen.output_inline ?? null).toBeNull();
    expect(seen.cost_usdg).toBe("0.002852"); // status/cost/hashes stay public
    expect(seen.requester.toLowerCase()).toBe(account.address.toLowerCase());
  });

  it("idempotency key: a retry returns the same job and authorizes nothing new", async () => {
    const h = harness();
    const { client } = sdk(h);
    const key = crypto.randomUUID();
    const a = await client.run({ ...args, idempotencyKey: key });
    const b = await client.run({ ...args, idempotencyKey: key });
    expect(b.job_id).toBe(a.job_id);
    expect(h.facilitator.verify).toHaveBeenCalledTimes(1);
  });

  it("surfaces API validation errors with their code", async () => {
    const h = harness();
    const { client } = sdk(h);
    const err = await client.run({ ...args, model: "not/allowed" }).catch((e) => e);
    expect(err).toBeInstanceOf(ExecPodApiError);
    expect(err.code).toBe("MODEL_NOT_ALLOWED");
  });
});
