import { describe, expect, it, vi } from "vitest";
import { createApp, type FacilitatorCore } from "../src/app.js";
import { memoryLock } from "../src/lock.js";

const USDG = "0x1000000000000000000000000000000000000001";
const PAYTO = "0x2000000000000000000000000000000000000002";
const KEY = "k".repeat(40);

function body(over: Record<string, unknown> = {}, acceptedOver: Record<string, unknown> = {}) {
  const req = {
    scheme: "upto",
    network: "eip155:46630",
    amount: "500000",
    asset: USDG,
    payTo: PAYTO,
    maxTimeoutSeconds: 720,
    extra: {},
    ...over,
  };
  return {
    x402Version: 2,
    paymentPayload: { x402Version: 2, accepted: { ...req, ...acceptedOver }, payload: { signature: "0x" } },
    paymentRequirements: req,
  };
}

function setup(core: Partial<FacilitatorCore> = {}) {
  const full: FacilitatorCore = {
    verify: vi.fn(async () => ({ isValid: true, payer: "0xabc" })),
    settle: vi.fn(async () => ({ success: true, transaction: "0xtx", network: "eip155:46630", amount: "1" })),
    getSupported: () => ({ kinds: [{ x402Version: 2, scheme: "upto", network: "eip155:46630" }] }),
    ...core,
  } as FacilitatorCore;
  const app = createApp({
    core: full,
    lock: memoryLock(),
    apiKey: KEY,
    chainId: 46630,
    usdgAddress: USDG,
    revenueWallet: PAYTO,
  });
  const post = (path: string, b: unknown, key: string | null = KEY) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(b),
    });
  return { app, core: full, post };
}

describe("facilitator HTTP", () => {
  it("serves /supported and /health without auth", async () => {
    const { app } = setup();
    expect((await app.request("/health")).status).toBe(200);
    expect(await (await app.request("/supported")).json()).toMatchObject({ kinds: [{ scheme: "upto" }] });
  });

  it("requires the API key for verify and settle", async () => {
    const { post, core } = setup();
    expect((await post("/verify", body(), null)).status).toBe(401);
    expect((await post("/settle", body(), "wrong".repeat(8))).status).toBe(401);
    expect(core.verify).not.toHaveBeenCalled();
    expect(core.settle).not.toHaveBeenCalled();
  });

  it("verifies a well-formed request", async () => {
    const { post, core } = setup();
    const r = await post("/verify", body());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ isValid: true, payer: "0xabc" });
    expect(core.verify).toHaveBeenCalledOnce();
  });

  it.each([
    [{ scheme: "exact" }, "unsupported_scheme"],
    [{ network: "eip155:4663" }, "invalid_network"],
    [{ asset: "0x3000000000000000000000000000000000000003" }, "invalid_asset"],
    [{ payTo: "0x3000000000000000000000000000000000000003" }, "invalid_pay_to"],
  ])("rejects foreign requirements %o", async (over, reason) => {
    const { post, core } = setup();
    expect(await (await post("/verify", body(over))).json()).toMatchObject({
      isValid: false,
      invalidReason: reason,
    });
    expect(await (await post("/settle", body(over))).json()).toMatchObject({
      success: false,
      errorReason: reason,
    });
    expect(core.verify).not.toHaveBeenCalled();
    expect(core.settle).not.toHaveBeenCalled();
  });

  it("rejects a payload whose accepted scheme differs", async () => {
    const { post } = setup();
    expect(await (await post("/verify", body({}, { scheme: "exact" }))).json()).toMatchObject({
      isValid: false,
    });
  });

  it("rejects malformed bodies", async () => {
    const { post } = setup();
    expect((await post("/verify", { x402Version: 1 })).status).toBe(400);
    expect((await post("/settle", body({ amount: "-1" }))).status).toBe(400);
  });

  it("serializes settlements", async () => {
    let active = 0;
    let maxActive = 0;
    const { post } = setup({
      settle: vi.fn(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 20));
        active--;
        return { success: true, transaction: "0xtx", network: "eip155:46630" as const };
      }),
    });
    await Promise.all([post("/settle", body()), post("/settle", body()), post("/settle", body())]);
    expect(maxActive).toBe(1);
  });
});
