import { GPU_RATES_MICRO, type GpuType, type TemplateSpec } from "./templates.js";

export const DEFAULT_MARKUP_BPS = 1000;
export const MIN_BILLABLE_MS = 1000;
/**
 * Flat fee added to every charged job (0.015 USDG). It pays for the two transactions ExecPod sends per job,
 * the settlement and the receipt, which cost more than a short job's GPU time. Jobs charged $0 pay no fee.
 */
export const DEFAULT_JOB_FEE_BASE = 15_000n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** price_per_sec (USDG base units) = ceil(runpod_rate × (1 + bps/10000)). */
export function pricePerSecBase(gpu: GpuType, markupBps: number = DEFAULT_MARKUP_BPS): bigint {
  if (!Number.isInteger(markupBps) || markupBps < 0)
    throw new Error("markupBps must be a non-negative integer");
  const rate = BigInt(GPU_RATES_MICRO[gpu]);
  return ceilDiv(rate * BigInt(10_000 + markupBps), 10_000n);
}

export interface TimeoutInput {
  maxSeconds: number;
  hardCapSec: number;
  maxUsdgBase: bigint;
  pricePerSecBase: bigint;
  minJobFeeBase?: bigint;
}

/**
 * Decision 5: effective timeout = min(max_seconds, hard cap, floor((max_usdg - fee) / price)).
 * A job therefore can never meter more than max_usdg. Returns 0 if the budget buys no time.
 */
export function effectiveTimeoutSec(i: TimeoutInput): number {
  if (i.pricePerSecBase <= 0n) throw new Error("price must be positive");
  const budget = i.maxUsdgBase - (i.minJobFeeBase ?? 0n);
  const affordable = budget > 0n ? Number(budget / i.pricePerSecBase) : 0;
  return Math.max(0, Math.min(Math.floor(i.maxSeconds), i.hardCapSec, affordable));
}

export interface CostInput {
  durationMs: number;
  pricePerSecBase: bigint;
  ceilingBase: bigint;
  minJobFeeBase?: bigint;
}

/** cost = min(ceiling, ceil(max(duration_ms, 1000) × price / 1000) + fee). */
export function meteredCostBase(i: CostInput): bigint {
  if (!Number.isFinite(i.durationMs) || i.durationMs < 0) throw new Error("durationMs must be >= 0");
  const ms = BigInt(Math.max(Math.ceil(i.durationMs), MIN_BILLABLE_MS));
  const cost = ceilDiv(ms * i.pricePerSecBase, 1000n) + (i.minJobFeeBase ?? 0n);
  return cost > i.ceilingBase ? i.ceilingBase : cost;
}

export type ExitStatus = "completed" | "timeout" | "failed_infra" | "failed_user";

/** Section 6.3 charge policy. Only completed and timeout jobs are charged. */
export function chargeForOutcome(exit: ExitStatus, cost: CostInput): bigint {
  switch (exit) {
    case "completed":
    case "timeout":
      return meteredCostBase(cost);
    case "failed_infra":
    case "failed_user":
      return 0n;
  }
}

export interface QuoteEstimate {
  estimatedMs: number;
  loadMs: number;
  runMs: number;
}

/** Section 7.3 linear model: est_ms = load_ms + overhead_ms + per_item_ms × items + per_token_ms × tokens. */
export function estimateDurationMs(t: TemplateSpec, items: number, estTokens: number): QuoteEstimate {
  const loadMs = Math.ceil(t.quote.load_ms);
  const q = t.quote;
  const runMs = Math.ceil(q.overhead_ms + q.per_item_ms * items + q.per_token_ms * estTokens);
  return { estimatedMs: loadMs + runMs, loadMs, runMs };
}
