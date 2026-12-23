import { encodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { verifyMessage, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it, vi } from "vitest";
import { ADDRESSES, hashBytes } from "@execpod/shared";
import { ExecPodApiError, ExecPodClient, ExecPodSafetyError, type JobResponse } from "../src/index.js";

const BASE = "http://api.test";
// The SDK pins the testnet USDG address and refuses any other payment asset.
const USDG = ADDRESSES[46630].usdg!;
const JOB = ("0x" + "ab".repeat(32)) as Hex;

const templates = (over: Record<string, unknown> = {}) => ({
  templates: [],
  chain_id: 46630,
  usdg_address: USDG,
  registry_address: null,
  ...over,
});

function requirements(over: Record<string, unknown> = {}): PaymentRequired {
  return {
    x402Version: 2,
    resource: { url: `${BASE}/v1/jobs`, description: "job", mimeType: "application/json" },
    accepts: [
      {
        scheme: "upto",
        network: "eip155:46630",
        amount: "500000",
        asset: USDG,
        payTo: "0x2000000000000000000000000000000000000002",
        maxTimeoutSeconds: 1020,
        extra: {
          name: "Global Dollar",
          version: "1",
          facilitatorAddress: "0x3000000000000000000000000000000000000003",
        },
        ...over,
      },
    ],
  } as PaymentRequired;
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
function fakeApi(routes: Record<string, Handler>) {
  const calls: { method: string; url: string; headers: Record<string, string>; body?: string }[] = [];
  const fetchFn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    calls.push({
      method,
      url,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body as string,
    });
    const key = `${method} ${url.replace(BASE, "").split("?")[0]}`;
    const h = routes[key] ?? routes[`${method} *`];
    if (!h) return Response.json({ error: { code: "NOT_FOUND", message: key } }, { status: 404 });
    return h(url, init);
  });
  return { fetch: fetchFn as unknown as typeof fetch, calls };
}

const json402 = (pr = requirements()) =>
  new Response(JSON.stringify(pr), {
    status: 402,
    headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr) },
  });

const runArgs = {
  templateId: "batch-inference",
  model: "Qwen/Qwen2.5-7B-Instruct",
  input: '{"id":"1","prompt":"hi"}\n',
  maxUsdg: "0.50",
  maxSeconds: 120,
};

function client(fetchFn: typeof fetch, withAccount = true) {
  return new ExecPodClient({
    apiBaseUrl: BASE + "/",
    fetch: fetchFn,
    ...(withAccount ? { account: privateKeyToAccount(generatePrivateKey()) } : {}),
  });
}

describe("run: client-side payment safety", () => {
  it("signs a Permit2 upto payload for exactly the ceiling and posts it", async () => {
    let posts = 0;
    const api = fakeApi({
      "GET /v1/templates": () => Response.json(templates()),
      "POST /v1/jobs": (_u, init) => {
        posts++;
        const sig = (init.headers as Record<string, string>)["PAYMENT-SIGNATURE"];
        if (!sig) return json402();
        const p = JSON.parse(Buffer.from(sig, "base64").toString());
        expect(p.payload.permit2Authorization.permitted).toMatchObject({ amount: "500000" });
        expect(p.accepted.amount).toBe("500000");
        return Response.json(
          {
            job_id: JOB,
            status: "queued",
            poll_url: `/v1/jobs/${JOB}`,
            max_usdg: "0.5",
            effective_timeout_sec: 120,
            access_token: "epat_x",
          },
          { status: 202 },
        );
      },
    });
    const onAuthorize = vi.fn();
    const job = await client(api.fetch).run({ ...runArgs, onAuthorize });
    expect(job.job_id).toBe(JOB);
    expect(posts).toBe(2);
    expect(onAuthorize).toHaveBeenCalledWith(expect.objectContaining({ ceilingBase: 500_000n }));
    const body = JSON.parse(api.calls.find((c) => c.method === "POST")!.body!);
    expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.input).toBe(runArgs.input);
  });

  it("refuses a 402 asking for more than max_usdg", async () => {
    const api = fakeApi({
      "GET /v1/templates": () => Response.json(templates()),
      "POST /v1/jobs": () => json402(requirements({ amount: "500001" })),
    });
    await expect(client(api.fetch).run(runArgs)).rejects.toMatchObject({ code: "CEILING_EXCEEDED" });
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it.each([
    ["wrong network", { network: "eip155:4663" }, "PAYMENT_UNSUPPORTED"],
    ["exact scheme", { scheme: "exact" }, "PAYMENT_UNSUPPORTED"],
    ["wrong asset", { asset: "0x9999999999999999999999999999999999999999" }, "WRONG_ASSET"],
    ["no facilitator", { extra: { name: "Global Dollar", version: "1" } }, "PAYMENT_UNSUPPORTED"],
  ])("refuses %s", async (_n, over, code) => {
    const api = fakeApi({
      "GET /v1/templates": () => Response.json(templates()),
      "POST /v1/jobs": () => json402(requirements(over)),
    });
    await expect(client(api.fetch).run(runArgs)).rejects.toMatchObject({ code });
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("refuses an API on a different chain", async () => {
    const api = fakeApi({ "GET /v1/templates": () => Response.json(templates({ chain_id: 4663 })) });
    await expect(client(api.fetch).run(runArgs)).rejects.toMatchObject({ code: "WRONG_NETWORK" });
  });

  it("onAuthorize can veto before anything is signed", async () => {
    const api = fakeApi({
      "GET /v1/templates": () => Response.json(templates()),
      "POST /v1/jobs": () => json402(),
    });
    const veto = () => {
      throw new ExecPodSafetyError("DAILY_CAP", "cap");
    };
    await expect(client(api.fetch).run({ ...runArgs, onAuthorize: veto })).rejects.toMatchObject({
      code: "DAILY_CAP",
    });
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("needs a wallet", async () => {
    await expect(client(fakeApi({}).fetch, false).run(runArgs)).rejects.toMatchObject({ code: "NO_WALLET" });
  });

  it("maps 412 to a clear allowance error", async () => {
    const api = fakeApi({
      "GET /v1/templates": () => Response.json(templates()),
      "POST /v1/jobs": (_u, init) =>
        (init.headers as Record<string, string>)["PAYMENT-SIGNATURE"]
          ? Response.json(
              { error: { code: "PERMIT2_ALLOWANCE_REQUIRED", message: "Approve Permit2 for USDG once." } },
              { status: 412 },
            )
          : json402(),
    });
    const err = await client(api.fetch)
      .run(runArgs)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ExecPodApiError);
    expect(err).toMatchObject({ status: 412, code: "PERMIT2_ALLOWANCE_REQUIRED" });
    expect(err.message).toContain("ensurePermit2Allowance()");
  });

  it("uploads inputs above 256 KB and sends input_ref", async () => {
    const big = '{"id":"x","prompt":"' + "a".repeat(300 * 1024) + '"}\n';
    let put: { body: unknown; type: string } | null = null;
    const api = fakeApi({
      "GET /v1/templates": () => Response.json(templates()),
      "POST /v1/uploads": () =>
        Response.json({
          input_ref: "uploads/abc",
          upload_url: "http://files.test/put",
          expires_at: new Date().toISOString(),
        }),
      "PUT *": (_u, init) => {
        put = { body: init.body, type: (init.headers as Record<string, string>)["content-type"]! };
        return new Response(null, { status: 200 });
      },
      "POST /v1/jobs": () => json402(requirements({ amount: "600000" })),
    });
    await expect(client(api.fetch).run({ ...runArgs, input: big })).rejects.toMatchObject({
      code: "CEILING_EXCEEDED",
    });
    expect(put!.type).toBe("application/jsonl");
    expect((put!.body as Uint8Array).length).toBe(new TextEncoder().encode(big).length);
    const jobPost = JSON.parse(api.calls.find((c) => c.url.endsWith("/v1/jobs"))!.body!);
    expect(jobPost.input_ref).toBe("uploads/abc");
    expect(jobPost.input).toBeUndefined();
  });
});

describe("job reads", () => {
  const job = (over: Partial<JobResponse> = {}) =>
    ({
      job_id: JOB,
      status: "completed",
      settlement_status: "settled",
      receipt_status: "recorded",
      output_inline: "hello\n",
      output_encoding: "utf8",
      output_hash: hashBytes("hello\n"),
      ...over,
    }) as JobResponse;

  it("signs the EIP-191 output-access message when no token is given", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    let headers: Record<string, string> = {};
    const api = fakeApi({
      [`GET /v1/jobs/${JOB}`]: (_u, init) => {
        headers = init.headers as Record<string, string>;
        return Response.json({});
      },
    });
    const c = new ExecPodClient({ apiBaseUrl: BASE, fetch: api.fetch, account });
    await c.getJob(JOB).catch(() => {}); // body fails schema; only headers matter here
    const ts = Number(headers["x-execpod-timestamp"]);
    expect(Math.abs(ts - Date.now() / 1000)).toBeLessThan(5);
    expect(
      await verifyMessage({
        address: account.address,
        message: `ExecPod output access ${JOB} ${ts}`,
        signature: headers["x-execpod-signature"] as Hex,
      }),
    ).toBe(true);
  });

  it("uses the access token when given", async () => {
    let auth = "";
    const api = fakeApi({
      [`GET /v1/jobs/${JOB}`]: (_u, init) => {
        auth = (init.headers as Record<string, string>).authorization!;
        return Response.json({});
      },
    });
    await client(api.fetch)
      .getJob(JOB, { accessToken: "epat_t" })
      .catch(() => {});
    expect(auth).toBe("Bearer epat_t");
  });

  it("decodes inline outputs and checks the hash", async () => {
    const c = client(fakeApi({}).fetch);
    expect(new TextDecoder().decode((await c.getOutput(job()))!)).toBe("hello\n");
    const b64 = job({
      output_inline: Buffer.from([1, 2, 3]).toString("base64"),
      output_encoding: "base64",
      output_hash: hashBytes(new Uint8Array([1, 2, 3])),
    });
    expect(Array.from((await c.getOutput(b64))!)).toEqual([1, 2, 3]);
    await expect(c.getOutput(job({ output_hash: ("0x" + "00".repeat(32)) as Hex }))).rejects.toMatchObject({
      code: "OUTPUT_HASH_MISMATCH",
    });
    expect(await c.getOutput(job({ output_inline: null, output_url: null }))).toBeNull();
  });

  it("downloads URL outputs and checks the hash", async () => {
    const api = fakeApi({ "GET *": () => new Response("hello\n") });
    const c = client(api.fetch);
    const out = await c.getOutput(job({ output_inline: null, output_url: "http://files.test/o" }));
    expect(new TextDecoder().decode(out!)).toBe("hello\n");
  });
});

describe("browser safety", () => {
  it("uses no Node-only APIs, so the web app can bundle the SDK", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const dir = new URL("../src/", import.meta.url);
    for (const f of readdirSync(dir)) {
      const src = readFileSync(new URL(f, dir), "utf8");
      expect(src, f).not.toMatch(/from "node:|require\(|\bBuffer\.|\bprocess\./);
    }
  });
});
