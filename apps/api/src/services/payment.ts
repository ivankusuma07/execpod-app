import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { getAddress, type Address, type Hex } from "viem";
import { ADDRESSES, caip2, ExecPodError, USDG_EIP712, type SupportedChainId } from "@execpod/shared";
import { hmac, hmacEqual } from "../lib/crypto.js";

/** How long a 402 quote (and its locked price) stays valid. */
export const QUOTE_TTL_SEC = 600;
/** Section 15: authorizations must outlive the job by this margin. */
export const DEADLINE_MARGIN_SEC = 600;

export interface ExecPodExtra {
  price_per_sec_base: string;
  effective_timeout_sec: number;
  body_hash: Hex;
  expires_at: number;
  mac: string;
}

export interface RequirementsInput {
  chainId: number;
  usdg: Address;
  payTo: Address;
  facilitatorAddress: Address;
  maxBase: bigint;
  pricePerSecBase: bigint;
  effectiveTimeoutSec: number;
  bodyHash: Hex;
  secret: string;
  now: number;
  expiresAt?: number;
}

function macFields(x: Omit<ExecPodExtra, "mac">, amount: string, chainId: number): string {
  return [chainId, amount, x.price_per_sec_base, x.effective_timeout_sec, x.body_hash, x.expires_at].join(
    "|",
  );
}

export function buildRequirements(i: RequirementsInput): PaymentRequirements {
  const base = {
    price_per_sec_base: i.pricePerSecBase.toString(),
    effective_timeout_sec: i.effectiveTimeoutSec,
    body_hash: i.bodyHash,
    expires_at: i.expiresAt ?? i.now + QUOTE_TTL_SEC,
  };
  const amount = i.maxBase.toString();
  const execpod: ExecPodExtra = { ...base, mac: hmac(i.secret, macFields(base, amount, i.chainId)) };
  return {
    scheme: "upto",
    network: caip2(i.chainId),
    amount,
    asset: i.usdg,
    payTo: i.payTo,
    // The signed Permit2 deadline must cover queue + run + settle (Section 6.2 step 7).
    maxTimeoutSeconds: i.effectiveTimeoutSec + DEADLINE_MARGIN_SEC + 300,
    extra: { ...USDG_EIP712, facilitatorAddress: i.facilitatorAddress, execpod },
  };
}

export function paymentRequired(
  resourceUrl: string,
  requirements: PaymentRequirements,
  error?: string,
): PaymentRequired {
  return {
    x402Version: 2,
    ...(error ? { error } : {}),
    resource: {
      url: resourceUrl,
      description: "ExecPod GPU job (pay per GPU second, capped)",
      mimeType: "application/json",
    },
    accepts: [requirements],
  };
}

export interface VerifiedPaymentShape {
  payload: PaymentPayload;
  requirements: PaymentRequirements;
  extra: ExecPodExtra;
  from: Address;
  nonce: bigint;
  deadline: bigint;
}

const bad = (m: string, d: Record<string, unknown> = {}) => new ExecPodError("PAYMENT_INVALID", m, d);

/**
 * Structural checks before calling the facilitator: the payment must answer a 402 we issued for
 * this exact request body (HMAC), sign the full ceiling, and outlive the job.
 */
export function checkPaymentHeader(
  header: string,
  o: { chainId: number; usdg: Address; payTo: Address; bodyHash: Hex; secret: string; now: number },
): VerifiedPaymentShape {
  let payload: PaymentPayload;
  try {
    payload = decodePaymentSignatureHeader(header);
  } catch {
    throw bad("PAYMENT-SIGNATURE header is not a valid x402 payment payload.");
  }
  if (payload.x402Version !== 2) throw bad("Only x402Version 2 is supported.");
  const req = payload.accepted;
  const extra = (req?.extra as { execpod?: ExecPodExtra } | undefined)?.execpod;
  if (!req || !extra) throw bad("Payment does not reference an ExecPod quote.");
  if (req.scheme !== "upto" || req.network !== caip2(o.chainId)) throw bad("Wrong scheme or network.");
  if (getAddress(req.asset) !== getAddress(o.usdg) || getAddress(req.payTo) !== getAddress(o.payTo)) {
    throw bad("Wrong asset or payee.");
  }
  const { mac, ...rest } = extra;
  if (!hmacEqual(mac, hmac(o.secret, macFields(rest, req.amount, o.chainId))))
    throw bad("Quote signature mismatch.");
  if (extra.body_hash !== o.bodyHash) throw bad("Payment was issued for a different request body.");
  if (extra.expires_at < o.now)
    throw bad("Quote expired; request a new 402.", { expired_at: extra.expires_at });

  const auth = (payload.payload as { permit2Authorization?: Record<string, unknown> })
    .permit2Authorization as
    | {
        from: string;
        permitted: { token: string; amount: string };
        spender: string;
        nonce: string;
        deadline: string;
      }
    | undefined;
  if (!auth) throw bad("Expected an upto Permit2 authorization.");
  const proxy = ADDRESSES[o.chainId as SupportedChainId]?.uptoPermit2Proxy;
  if (!proxy || getAddress(auth.spender) !== getAddress(proxy))
    throw bad("Permit2 spender must be the upto proxy.");
  if (getAddress(auth.permitted.token) !== getAddress(o.usdg)) throw bad("Permit2 token must be USDG.");
  if (auth.permitted.amount !== req.amount) throw bad("Signed amount must equal max_usdg.");
  const deadline = BigInt(auth.deadline);
  const minDeadline = BigInt(o.now + extra.effective_timeout_sec + DEADLINE_MARGIN_SEC);
  if (deadline < minDeadline) {
    throw bad("Permit2 deadline is too short for this job.", { min_deadline: minDeadline.toString() });
  }
  return {
    payload,
    requirements: req,
    extra,
    from: getAddress(auth.from),
    nonce: BigInt(auth.nonce),
    deadline,
  };
}

/** Map facilitator verify failures to API errors (Section 8 codes). */
export function verifyFailure(reason: string | undefined): ExecPodError {
  switch (reason) {
    case "permit2_allowance_required":
      return new ExecPodError(
        "PERMIT2_ALLOWANCE_REQUIRED",
        "Approve Permit2 for USDG once: approve(0x000000000022D473030F116dDEE9F6B43aC78BA3, max). " +
          "The SDK/MCP `ensurePermit2Allowance()` does this for you.",
      );
    case "permit2_insufficient_balance":
    case "insufficient_funds":
      return new ExecPodError("INSUFFICIENT_USDG", "USDG balance is below max_usdg.");
    default:
      return new ExecPodError("PAYMENT_INVALID", `Payment verification failed (${reason ?? "unknown"}).`, {
        reason: reason ?? null,
      });
  }
}
