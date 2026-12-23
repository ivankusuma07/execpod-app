import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const base = {
  RPC_URL: "http://127.0.0.1:8545",
  DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://x",
  S3_ENDPOINT: "http://s3",
  S3_ACCESS_KEY_ID: "id",
  S3_SECRET_ACCESS_KEY: "secret",
  API_SECRET: "x".repeat(40),
  X402_FACILITATOR_URL: "http://facilitator:8788",
  FACILITATOR_API_KEY: "k".repeat(40),
  USDG_ADDRESS: "0x2000000000000000000000000000000000000002",
  REVENUE_WALLET_ADDRESS: "0x3000000000000000000000000000000000000003",
} as Record<string, string>;

describe("config", () => {
  it("never echoes values in errors, only key names", () => {
    expect(() => loadConfig({ ...base, API_SECRET: "short-secret-value" })).toThrow(/API_SECRET/);
    try {
      loadConfig({ ...base, API_SECRET: "short-secret-value" });
    } catch (e) {
      expect(String(e)).not.toContain("short-secret-value");
    }
  });

  it("requires REGISTRY_DEPLOY_BLOCK once a registry is configured", () => {
    const registry = { RECEIPT_REGISTRY_ADDRESS: "0x1000000000000000000000000000000000000001" };
    expect(() => loadConfig({ ...base, ...registry })).toThrow(/REGISTRY_DEPLOY_BLOCK/);
    expect(loadConfig({ ...base, ...registry, REGISTRY_DEPLOY_BLOCK: "123" }).REGISTRY_DEPLOY_BLOCK).toBe(
      123n,
    );
    expect(loadConfig(base).REGISTRY_DEPLOY_BLOCK).toBe(0n);
  });

  it("charges the 0.015 USDG job fee unless told otherwise, and rejects a malformed one", () => {
    expect(loadConfig(base).MIN_JOB_FEE_USDG).toBe("0.015");
    expect(loadConfig({ ...base, MIN_JOB_FEE_USDG: "0" }).MIN_JOB_FEE_USDG).toBe("0");
    expect(() => loadConfig({ ...base, MIN_JOB_FEE_USDG: "1.5c" })).toThrow(/MIN_JOB_FEE_USDG/);
  });
});
