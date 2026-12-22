import { describe, expect, it } from "vitest";
import { decodeAbiParameters, hexToString } from "viem";
import { computeJobId, gpuTypeBytes32, hashBytes, templateIdHash } from "../src/ids.js";

describe("ids and hashes", () => {
  const requester = "0x1111111111111111111111111111111111111111" as const;

  it("computes deterministic job ids per (chain, requester, nonce)", () => {
    const a = computeJobId(46630, requester, 1n);
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(computeJobId(46630, requester, 1n)).toBe(a);
    expect(computeJobId(4663, requester, 1n)).not.toBe(a);
    expect(computeJobId(46630, requester, 2n)).not.toBe(a);
  });

  it("hashes with keccak256", () => {
    // keccak256("") is a well-known constant
    expect(hashBytes(new Uint8Array())).toBe(
      "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    );
    expect(hashBytes("abc")).toBe(hashBytes(new TextEncoder().encode("abc")));
    expect(templateIdHash("batch-inference@1.0.0")).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("encodes gpu type as right-padded bytes32", () => {
    const b = gpuTypeBytes32("AMPERE_24");
    expect(b).toHaveLength(66);
    expect(b.startsWith("0x414d50455245")).toBe(true);
    expect(hexToString(b, { size: 32 })).toBe("AMPERE_24");
    expect(decodeAbiParameters([{ type: "bytes32" }], b)[0]).toBe(b);
  });
});
