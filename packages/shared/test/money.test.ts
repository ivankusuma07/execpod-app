import { describe, expect, it } from "vitest";
import { formatUsdg, formatUsdgFixed, parseUsdg } from "../src/money.js";

describe("USDG money", () => {
  it("parses decimal strings to base units", () => {
    expect(parseUsdg("0.50")).toBe(500_000n);
    expect(parseUsdg("0.0248")).toBe(24_800n);
    expect(parseUsdg("5")).toBe(5_000_000n);
    expect(parseUsdg("0.000001")).toBe(1n);
  });
  it("rejects ambiguous input", () => {
    for (const bad of ["", ".5", "1.", "01", "-1", "1e3", "0.0000001", "1,5", " 1", "NaN"]) {
      expect(() => parseUsdg(bad), bad).toThrow();
    }
  });
  it("formats base units minimally", () => {
    expect(formatUsdg(24_800n)).toBe("0.0248");
    expect(formatUsdg(500_000n)).toBe("0.5");
    expect(formatUsdg(0n)).toBe("0");
    expect(formatUsdg(1_000_000n)).toBe("1");
    expect(formatUsdgFixed(24_800n, 4)).toBe("0.0248");
    expect(formatUsdgFixed(1n, 4)).toBe("0.0000");
  });
  it("round-trips", () => {
    for (const v of [0n, 1n, 999_999n, 123_456_789n]) expect(parseUsdg(formatUsdg(v))).toBe(v);
  });
});
