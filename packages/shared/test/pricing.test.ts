import { describe, expect, it } from "vitest";
import {
  chargeForOutcome,
  effectiveTimeoutSec,
  estimateDurationMs,
  meteredCostBase,
  pricePerSecBase,
} from "../src/pricing.js";
import { TEMPLATES } from "../src/templates.js";

describe("pricing", () => {
  it("applies the markup and rounds up", () => {
    expect(pricePerSecBase("AMPERE_24", 1000)).toBe(230n); // 209 × 1.1 = 229.9
    expect(pricePerSecBase("ADA_24", 1000)).toBe(411n); // 373 × 1.1 = 410.3
    expect(pricePerSecBase("ADA_48_PRO", 1000)).toBe(578n); // 525 × 1.1 = 577.5
    expect(pricePerSecBase("AMPERE_24", 0)).toBe(209n);
  });

  it("caps the timeout by max_seconds, hard cap and budget", () => {
    const base = { hardCapSec: 600, pricePerSecBase: 227n };
    expect(effectiveTimeoutSec({ ...base, maxSeconds: 120, maxUsdgBase: 500_000n })).toBe(120);
    expect(effectiveTimeoutSec({ ...base, maxSeconds: 9999, maxUsdgBase: 500_000n })).toBe(600);
    expect(effectiveTimeoutSec({ ...base, maxSeconds: 600, maxUsdgBase: 10_000n })).toBe(44); // 10000/227
    expect(effectiveTimeoutSec({ ...base, maxSeconds: 600, maxUsdgBase: 100n })).toBe(0);
    expect(
      effectiveTimeoutSec({ ...base, maxSeconds: 600, maxUsdgBase: 10_000n, minJobFeeBase: 10_000n }),
    ).toBe(0);
  });

  it("never meters more than the budget allowed by the timeout", () => {
    for (let max = 1_000n; max < 2_000_000n; max += 7_919n) {
      const price = 227n;
      const t = effectiveTimeoutSec({
        maxSeconds: 600,
        hardCapSec: 600,
        maxUsdgBase: max,
        pricePerSecBase: price,
      });
      const cost = meteredCostBase({ durationMs: t * 1000, pricePerSecBase: price, ceilingBase: max });
      expect(cost <= max).toBe(true);
      if (t >= 1) expect(BigInt(t) * price <= max).toBe(true);
    }
  });

  it("meters by the millisecond with a 1s minimum and the ceiling", () => {
    const p = { pricePerSecBase: 227n, ceilingBase: 500_000n };
    expect(meteredCostBase({ ...p, durationMs: 12_400 })).toBe(2_815n); // ceil(12400*227/1000)=2814.8
    expect(meteredCostBase({ ...p, durationMs: 10 })).toBe(227n);
    expect(meteredCostBase({ ...p, durationMs: 0 })).toBe(227n);
    expect(meteredCostBase({ ...p, durationMs: 10_000_000 })).toBe(500_000n);
    expect(meteredCostBase({ ...p, durationMs: 1000, minJobFeeBase: 100n })).toBe(327n);
  });

  it("follows the charge policy table", () => {
    const c = { durationMs: 5000, pricePerSecBase: 227n, ceilingBase: 500_000n };
    expect(chargeForOutcome("completed", c)).toBe(1_135n);
    expect(chargeForOutcome("timeout", c)).toBe(1_135n);
    expect(chargeForOutcome("failed_infra", c)).toBe(0n);
    expect(chargeForOutcome("failed_user", c)).toBe(0n);
  });

  it("estimates with the linear quote model", () => {
    const t = TEMPLATES["embedding"];
    const e = estimateDurationMs(t, 100, 1000);
    expect(e.estimatedMs).toBe(e.loadMs + e.runMs);
    expect(e.loadMs).toBe(t.quote.load_ms);
    // Fixed overhead is part of the run, not of the model load.
    expect(estimateDurationMs(t, 0, 0).runMs).toBe(t.quote.overhead_ms);
  });
});
