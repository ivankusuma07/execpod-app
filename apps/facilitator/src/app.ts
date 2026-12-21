import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { caip2 } from "@execpod/shared";
import type { SettleLock } from "./lock.js";

/** The subset of x402Facilitator this service needs (eases testing). */
export interface FacilitatorCore {
  verify(p: PaymentPayload, r: PaymentRequirements): Promise<VerifyResponse>;
  settle(p: PaymentPayload, r: PaymentRequirements): Promise<SettleResponse>;
  getSupported(): unknown;
}

export interface AppDeps {
  core: FacilitatorCore;
  lock: SettleLock;
  apiKey: string;
  chainId: number;
  usdgAddress: string;
  revenueWallet: string;
  log?: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
}

const bodySchema = z.object({
  x402Version: z.literal(2),
  paymentPayload: z.looseObject({
    x402Version: z.literal(2),
    accepted: z.looseObject({}),
    payload: z.looseObject({}),
  }),
  paymentRequirements: z.looseObject({
    scheme: z.string(),
    network: z.string(),
    amount: z.string().regex(/^\d+$/),
    asset: z.string(),
    payTo: z.string(),
    maxTimeoutSeconds: z.number(),
  }),
});

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp(deps: AppDeps) {
  const app = new Hono();
  const network = caip2(deps.chainId);
  const lower = (s: string) => s.toLowerCase();

  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/supported", (c) => c.json(deps.core.getSupported() as object));

  // Everything below moves money: callers must hold the API key.
  app.use("/verify", auth);
  app.use("/settle", auth);

  async function auth(c: Parameters<Parameters<typeof app.use>[1]>[0], next: () => Promise<void>) {
    const h = c.req.header("authorization") ?? "";
    if (!h.startsWith("Bearer ") || !safeEqual(h.slice(7), deps.apiKey)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  }

  /** Policy on top of the scheme checks: our scheme, chain, token and payee only. */
  function policy(body: z.infer<typeof bodySchema>): string | null {
    const r = body.paymentRequirements;
    const a = body.paymentPayload.accepted as Record<string, unknown>;
    if (r.scheme !== "upto" || a.scheme !== "upto") return "unsupported_scheme";
    if (r.network !== network || a.network !== network) return "invalid_network";
    if (lower(r.asset) !== lower(deps.usdgAddress)) return "invalid_asset";
    if (lower(r.payTo) !== lower(deps.revenueWallet)) return "invalid_pay_to";
    return null;
  }

  app.post("/verify", async (c) => {
    const parsed = bodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ isValid: false, invalidReason: "invalid_request" }, 400);
    const reason = policy(parsed.data);
    if (reason) return c.json({ isValid: false, invalidReason: reason });
    const res = await deps.core.verify(
      parsed.data.paymentPayload as unknown as PaymentPayload,
      parsed.data.paymentRequirements as unknown as PaymentRequirements,
    );
    deps.log?.info({ isValid: res.isValid, reason: res.invalidReason, payer: res.payer }, "verify");
    return c.json(res);
  });

  app.post("/settle", async (c) => {
    const parsed = bodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ success: false, errorReason: "invalid_request", transaction: "", network }, 400);
    }
    const reason = policy(parsed.data);
    if (reason) return c.json({ success: false, errorReason: reason, transaction: "", network });
    const res = await deps.lock.run(() =>
      deps.core.settle(
        parsed.data.paymentPayload as unknown as PaymentPayload,
        parsed.data.paymentRequirements as unknown as PaymentRequirements,
      ),
    );
    const log = res.success ? deps.log?.info : deps.log?.warn;
    log?.call(
      deps.log,
      {
        success: res.success,
        reason: res.errorReason,
        tx: res.transaction,
        amount: parsed.data.paymentRequirements.amount,
        payer: res.payer,
      },
      "settle",
    );
    return c.json(res);
  });

  return app;
}
