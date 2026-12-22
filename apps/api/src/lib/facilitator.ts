import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";

export interface FacilitatorClient {
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
  /** Facilitator signer address, advertised to clients as extra.facilitatorAddress. */
  facilitatorAddress(): Promise<string>;
}

export function httpFacilitator(baseUrl: string, apiKey: string): FacilitatorClient {
  let cachedAddress: string | null = null;
  async function post<T>(path: string, body: unknown): Promise<T> {
    const r = await fetch(new URL(path, baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    if (r.status >= 500 || r.status === 401) throw new Error(`facilitator ${path} HTTP ${r.status}`);
    return (await r.json()) as T;
  }
  return {
    verify: (paymentPayload, paymentRequirements) =>
      post("/verify", { x402Version: 2, paymentPayload, paymentRequirements }),
    settle: (paymentPayload, paymentRequirements) =>
      post("/settle", { x402Version: 2, paymentPayload, paymentRequirements }),
    async facilitatorAddress() {
      if (cachedAddress) return cachedAddress;
      const r = await fetch(new URL("/supported", baseUrl), { signal: AbortSignal.timeout(10_000) });
      const s = (await r.json()) as { kinds: { scheme: string; extra?: { facilitatorAddress?: string } }[] };
      const addr = s.kinds.find((k) => k.scheme === "upto")?.extra?.facilitatorAddress;
      if (!addr) throw new Error("facilitator does not advertise an upto facilitatorAddress");
      cachedAddress = addr;
      return addr;
    },
  };
}
