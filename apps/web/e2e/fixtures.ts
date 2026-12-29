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
