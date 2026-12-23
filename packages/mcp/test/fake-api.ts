import { encodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { ADDRESSES, hashBytes } from "@execpod/shared";

export const BASE = "http://api.test";
// The SDK pins the testnet USDG address and refuses any other payment asset.
export const USDG = ADDRESSES[46630].usdg!;
export const JOB = "0x" + "ab".repeat(32);

/** Minimal ExecPod API: templates, quote, 402 → 202 jobs flow, job reads. */
export function fakeApi(opts: { cost?: string; status?: number; errorCode?: string } = {}) {
  const calls: { method: string; path: string; headers: Record<string, string>; body?: string }[] = [];
  let paidCeiling = "0";
  const output = '{"id":"q1","output":"hello"}\n';
  const job = () => ({
    job_id: JOB,
    template_id: "batch-inference",
    template_version: "batch-inference@1.0.0",
    model: "Qwen/Qwen2.5-7B-Instruct",
    requester: "0x4000000000000000000000000000000000000004",
    status: "completed",
    settlement_status: "settled",
    receipt_status: "recorded",
    gpu_type: "AMPERE_24",
    duration_sec: 12.4,
    duration_ms: 12_400,
    load_ms: 4_000,
    run_ms: 8_400,
    cost_usdg: "0.002815",
    cost_base_units: opts.cost ?? "2815",
    max_usdg: "0.5",
    output_inline: output,
    output_encoding: "utf8",
    output_url: null,
    input_hash: "0x" + "11".repeat(32),
    output_hash: hashBytes(output),
    payment_tx: "0x" + "22".repeat(32),
    receipt_tx: "0x" + "33".repeat(32),
    metrics: null,
    error: null,
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  });

  const fetchFn = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ method, path: url.pathname, headers, body: init.body as string | undefined });
    if (method === "GET" && url.pathname === "/v1/templates") {
      return Response.json({ templates: [], chain_id: 46630, usdg_address: USDG, registry_address: null });
    }
    if (method === "POST" && url.pathname === "/v1/quote") {
      return Response.json({
        valid: true,
        estimated_duration_sec: 13,
        estimated_load_sec: 4,
        estimated_run_sec: 9,
        estimated_cost_usdg: "0.002951",
        worst_case_cost_usdg: "0.02724",
        effective_timeout_sec: 120,
        gpu_type: "AMPERE_24",
        price_per_sec_usdg: "0.00023",
        estimate_measured: false,
        quote_id: "q_1",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      });
    }
    if (method === "POST" && url.pathname === "/v1/jobs") {
      const body = JSON.parse(String(init.body));
      if (!headers["PAYMENT-SIGNATURE"]) {
        const ceiling = BigInt(Math.round(Number(body.max_usdg) * 1e6)).toString();
        const pr: PaymentRequired = {
          x402Version: 2,
          resource: { url: `${BASE}/v1/jobs`, description: "job", mimeType: "application/json" },
          accepts: [
            {
              scheme: "upto",
              network: "eip155:46630",
              amount: ceiling,
              asset: USDG,
              payTo: "0x2000000000000000000000000000000000000002",
              maxTimeoutSeconds: 1020,
              extra: {
                name: "Global Dollar",
                version: "1",
                facilitatorAddress: "0x3000000000000000000000000000000000000003",
              },
            },
          ],
        } as PaymentRequired;
        return new Response(JSON.stringify(pr), {
          status: 402,
          headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr) },
        });
      }
      paidCeiling = JSON.parse(Buffer.from(headers["PAYMENT-SIGNATURE"], "base64").toString()).accepted
        .amount;
      if (opts.status) {
        return Response.json(
          { error: { code: opts.errorCode ?? "PAYMENT_INVALID", message: "rejected" } },
          { status: opts.status },
        );
      }
      return Response.json(
        {
          job_id: JOB,
          status: "queued",
          poll_url: `/v1/jobs/${JOB}`,
          max_usdg: body.max_usdg,
          effective_timeout_sec: 120,
          access_token: "epat_secret_token",
        },
        { status: 202 },
      );
    }
    if (method === "GET" && url.pathname === `/v1/jobs/${JOB}`) return Response.json(job());
    return Response.json({ error: { code: "JOB_NOT_FOUND", message: "not found" } }, { status: 404 });
  };
  return { fetch: fetchFn as typeof fetch, calls, paidCeiling: () => paidCeiling, output };
}
