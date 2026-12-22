import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DailyCapError, SpendLedger } from "../src/ledger.js";

const file = async () => join(await mkdtemp(join(tmpdir(), "ledger-")), "spend.json");

describe("SpendLedger", () => {
  it("counts ceilings until settled, then actuals; window rolls after 24h", async () => {
    let now = Date.parse("2026-12-22T00:00:00Z");
    const l = new SpendLedger(await file(), () => now);
    const id = await l.reserve(500_000n, 1_000_000n);
    expect(await l.spent24h()).toBe(500_000n);
    await l.attach(id, "0xjob");
    await l.settle({ jobId: "0xjob" }, 2815n);
    expect(await l.spent24h()).toBe(2815n);
    await l.settle({ jobId: "0xjob" }, 9_999_999n); // never above the ceiling
    expect(await l.spent24h()).toBe(500_000n);
    now += 24 * 3600 * 1000;
    expect(await l.spent24h()).toBe(0n);
  });

  it("refuses a reservation over the cap", async () => {
    const l = new SpendLedger(await file());
    await l.reserve(700_000n, 1_000_000n);
    await expect(l.reserve(400_000n, 1_000_000n)).rejects.toBeInstanceOf(DailyCapError);
    await l.reserve(300_000n, 1_000_000n);
  });

  it("concurrent reservations cannot overshoot the cap (separate instances, same file)", async () => {
    const f = await file();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => new SpendLedger(f).reserve(300_000n, 1_000_000n)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(await new SpendLedger(f).spent24h()).toBe(900_000n);
  });

  it("a corrupt ledger fails closed instead of resetting spend", async () => {
    const f = await file();
    await writeFile(f, "{not json");
    await expect(new SpendLedger(f).reserve(1n, 10n)).rejects.toThrow(/unreadable/);
  });
});
