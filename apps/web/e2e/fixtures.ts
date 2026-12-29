import { ADDRESSES, templateIdHash } from "@execpod/shared";
import { receiptRegistryAbi } from "@execpod/shared/abi";
import { encodeEventTopics, encodeFunctionResult, erc20Abi, numberToHex, stringToHex } from "viem";
import { enabledModels, formatUsdg, pricePerSecBase, TEMPLATE_IDS, TEMPLATES } from "@execpod/shared";
import { test as base, type Page, type Route } from "@playwright/test";

/** Anything the web app calls on the API: matched on path so it works for any NEXT_PUBLIC_API_BASE_URL. */
const API_RE = /^https?:\/\/[^/]+\/v1\/(health|templates|quote|uploads|jobs|receipts|stats|openapi\.json)/;

export const templatesBody = {
  chain_id: 46630,
  usdg_address: null,
  registry_address: null,
  templates: TEMPLATE_IDS.map((id) => {
    const t = TEMPLATES[id];
    const p = pricePerSecBase(t.gpu_type);
    return {
      template_id: id,
      version: t.version,
      gpu_type: t.gpu_type,
      price_per_sec_usdg: formatUsdg(p),
      price_per_sec_base_units: p.toString(),
      job_fee_usdg: "0.015",
      hard_cap_sec: t.hard_cap_sec,
      min_timeout_sec: t.min_timeout_sec,
      max_input_bytes: t.max_input_bytes,
      max_items: t.max_items,
      models: enabledModels(t),
      params_schema: { type: "object", properties: t.params },
    };
  }),
};

export const quoteBody = {
  valid: true,
  estimated_duration_sec: 45.4,
  estimated_load_sec: 45,
  estimated_run_sec: 0.4,
  estimated_cost_usdg: "0.025442",
  worst_case_cost_usdg: "0.0426",
  effective_timeout_sec: 120,
  gpu_type: "AMPERE_24",
  price_per_sec_usdg: "0.00023",
  job_fee_usdg: "0.015",
  estimate_measured: false,
  quote_id: "q_test",
  expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
};

type Handler = (route: Route, path: string) => Promise<void> | void;
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify(body),
  });

/** API down: every call fails at the network level. */
export async function apiDown(page: Page) {
  await page.route(API_RE, (r) => r.abort("connectionrefused"));
}

/** An API with no receipts yet: real template spec, empty receipts, zero stats. */
export async function apiEmpty(page: Page, extra: Handler = () => undefined) {
  await page.route(API_RE, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "GET,POST,OPTIONS",
        },
      });
    }
    const path = new URL(req.url()).pathname;
    await extra(route, path);
    if (path === "/v1/templates") return json(route, templatesBody);
    if (path === "/v1/quote") return json(route, quoteBody);
    if (path === "/v1/receipts") return json(route, { receipts: [], next_cursor: null });
    if (path === "/v1/stats")
      return json(route, {
        completed_jobs: 0,
        total_gpu_seconds: 0,
        total_usdg_settled: "0",
        active_templates: 3,
      });
    if (path === "/v1/health") return json(route, { ok: true, accepting_jobs: true });
    return json(route, { error: { code: "JOB_NOT_FOUND", message: "not found" } }, 404);
  });
}

/**
 * A minimal injected EIP-1193 wallet stuck on the wrong network (Ethereum mainnet): it fails chain switches. It never signs: any
 * signing method rejects, so a test cannot move funds even by accident.
 */
export const WRONG_NETWORK_WALLET = `(() => {
  const account = "0x1111111111111111111111111111111111111111";
  let chainId = "0x1";
  let connected = false;
  const listeners = {};
  const emit = (e, v) => (listeners[e] || []).forEach((f) => f(v));
  window.ethereum = {
    isMetaMask: true,
    async request({ method, params }) {
      switch (method) {
        case "eth_requestAccounts": connected = true; emit("accountsChanged", [account]); return [account];
        case "eth_accounts": return connected ? [account] : [];
        case "eth_chainId": return chainId;
        case "net_version": return String(parseInt(chainId, 16));
        case "wallet_switchEthereumChain": { const e = new Error("stub wallet: switching is disabled"); e.code = -32603; throw e; }
        case "wallet_requestPermissions":
        case "wallet_getPermissions": return [{ parentCapability: "eth_accounts" }];
        default: { const e = new Error("stub wallet: " + method + " not supported"); e.code = 4200; throw e; }
      }
    },
    on(e, f) { (listeners[e] ||= []).push(f); return this; },
    removeListener(e, f) { listeners[e] = (listeners[e] || []).filter((x) => x !== f); return this; },
  };
})();`;

/** The same stub on ExecPod's testnet. It "signs" typed data with a constant, so the signature is never valid. */
export const SIGNING_WALLET = WRONG_NETWORK_WALLET.replace(
  'let chainId = "0x1";',
  'let chainId = "0xb626";',
).replace(
  "switch (method) {",
  'switch (method) { case "eth_signTypedData_v4": return "0x" + "11".repeat(64) + "1b";',
);

export const test = base;
export { expect } from "@playwright/test";

/**
 * The page content. Scope panel locators to it: while a page streams in, React keeps a hidden copy of each
 * late panel outside <main> for a moment, and an unscoped locator would match both.
 */
export const main = (page: Page) => page.locator("#main");

/** One finished job that the API and a mocked chain agree on, unless `paid` differs from its cost (19638). */
export async function verifiedReceipt(page: Page, id: string, paid = 19_638n) {
  const h = (b: string) => `0x${b.repeat(32)}` as const;
  const requester = "0x1111111111111111111111111111111111111111";
  const receipt = {
    job_id: id,
    template_id: "embedding",
    template_version: "embedding@1.0.0",
    requester,
    status: "completed",
    gpu_type: "AMPERE_24",
    duration_ms: 20_163,
    cost_usdg: "0.019638",
    input_hash: h("11"),
    output_hash: h("44"),
    payment_tx: h("22"),
    receipt_tx: h("33"),
    block_number: 1,
    recorded_at: new Date().toISOString(),
  };
  const cors = { "access-control-allow-origin": "*" };
  await apiEmpty(page);
  await page.route(/\/v1\/receipts\?/, (route) =>
    route.fulfill({
      headers: cors,
      json: { receipts: [{ ...receipt, blockscout_url: "https://example.com/tx" }], next_cursor: null },
    }),
  );
  await page.route(`**/v1/receipts/${id}`, (route) =>
    route.fulfill({ headers: cors, json: { ...receipt, blockscout_url: "https://example.com/tx" } }),
  );
  await page.route(`**/v1/jobs/${id}`, (route) =>
    route.fulfill({
      headers: cors,
      json: {
        ...receipt,
        model: "m",
        settlement_status: "settled",
        receipt_status: "recorded",
        duration_sec: 20.163,
        load_ms: 1,
        run_ms: 1,
        cost_base_units: "19638",
        job_fee_usdg: "0.015",
        max_usdg: "0.5",
        output_inline: null,
        output_encoding: null,
        output_url: null,
        metrics: null,
        error: null,
        created_at: receipt.recorded_at,
        started_at: receipt.recorded_at,
        finished_at: receipt.recorded_at,
      },
    }),
  );
  // The chain agrees with the API: the same receipt, paid by one USDG transfer of the same amount.
  const onChain = encodeFunctionResult({
    abi: receiptRegistryAbi,
    functionName: "receipts",
    result: {
      requester,
      status: 1,
      recordedAt: 1n,
      templateId: templateIdHash("embedding@1.0.0"),
      inputHash: h("11"),
      outputHash: h("44"),
      paymentTx: h("22"),
      durationMs: 20_163,
      costUsdg: 19_638n,
      gpuType: stringToHex("AMPERE_24", { size: 32 }),
    } as never,
  });
  const log = {
    address: ADDRESSES[46630].usdg,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: requester, to: requester },
    }),
    data: numberToHex(paid, { size: 32 }),
    blockHash: h("66"),
    blockNumber: "0x1",
    logIndex: "0x0",
    transactionHash: h("22"),
    transactionIndex: "0x0",
    removed: false,
  };
  await page.route(
    () => true,
    async (route) => {
      const body = route.request().postData();
      if (!body?.includes('"jsonrpc"')) return route.fallback();
      const one = (c: { id: number; method: string }) => ({
        jsonrpc: "2.0",
        id: c.id,
        result:
          c.method === "eth_getTransactionReceipt"
            ? { status: "0x1", logs: [log], transactionHash: h("22"), blockNumber: "0x1", type: "0x2" }
            : c.method === "eth_chainId"
              ? "0xb626"
              : onChain,
      });
      const calls = JSON.parse(body);
      return route.fulfill({ json: Array.isArray(calls) ? calls.map(one) : one(calls), headers: cors });
    },
  );
}
