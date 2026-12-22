import { describe, expect, it } from "vitest";
import { canTransition, JOB_STATES, publicStatus, receiptStatus, settlementStatus } from "../src/states.js";

describe("job state machine", () => {
  it("allows the happy path", () => {
    const path = [
      "awaiting_payment",
      "payment_verified",
      "queued",
      "running",
      "completed",
      "settling",
      "settled",
      "receipt_recorded",
    ] as const;
    for (let i = 1; i < path.length; i++) expect(canTransition(path[i - 1]!, path[i]!)).toBe(true);
  });
  it("infra failure goes to not_charged and never to settled", () => {
    expect(canTransition("running", "failed_infra")).toBe(true);
    expect(canTransition("failed_infra", "settling")).toBe(true);
    expect(canTransition("settling", "not_charged")).toBe(true);
    expect(canTransition("not_charged", "settled")).toBe(false);
  });
  it("forbids skipping payment and leaving terminal states", () => {
    expect(canTransition("awaiting_payment", "running")).toBe(false);
    expect(canTransition("receipt_recorded", "settling")).toBe(false);
    for (const s of JOB_STATES) expect(canTransition(s, s)).toBe(false);
  });
  it("collapses to public statuses", () => {
    expect(publicStatus("payment_verified", null)).toBe("queued");
    expect(publicStatus("running", null)).toBe("running");
    expect(publicStatus("settled", "completed")).toBe("completed");
    expect(publicStatus("receipt_recorded", "timeout")).toBe("timeout");
    expect(publicStatus("not_charged", "failed_infra")).toBe("failed");
    expect(settlementStatus("receipt_failed")).toBe("settled");
    expect(receiptStatus("not_charged")).toBe("not_applicable");
  });
});
