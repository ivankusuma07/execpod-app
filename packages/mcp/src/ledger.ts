import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const DAY_MS = 24 * 3600 * 1000;
const LOCK_STALE_MS = 30_000;

export interface LedgerEntry {
  id: string;
  job_id: string | null;
  /** Ceiling authorized (base units, string). */
  ceiling_base: string;
  /** Actual settled cost once known; null while pending. */
  actual_base: string | null;
  at: string;
}

export class DailyCapError extends Error {
  readonly code = "DAILY_CAP_EXCEEDED";
}

/**
 * Rolling-24h spend ledger (Section 11.2) at ~/.execpod/spend.json. A job counts its ceiling at
 * authorization time and is corrected down to the actual cost after settlement. A lock file makes
 * check-and-reserve atomic across concurrent MCP processes.
 */
export class SpendLedger {
  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Spent in the last 24h: actual where known, else the ceiling. */
  async spent24h(): Promise<bigint> {
    return sum(await this.read(), this.now());
  }

  /** Reserves `ceiling` against `cap` or throws DailyCapError. Returns the reservation id. */
  async reserve(ceiling: bigint, cap: bigint): Promise<string> {
    return this.locked(async () => {
      const entries = await this.read();
      const spent = sum(entries, this.now());
      if (spent + ceiling > cap) {
        throw new DailyCapError(
          `Daily cap: ${fmt(spent)} USDG spent or reserved in the last 24h + ${fmt(ceiling)} would exceed DAILY_CAP_USDG ${fmt(cap)}.`,
        );
      }
      const id = randomUUID();
      entries.push({
        id,
        job_id: null,
        ceiling_base: ceiling.toString(),
        actual_base: null,
        at: new Date(this.now()).toISOString(),
      });
      await this.write(entries);
      return id;
    });
  }

  async attach(id: string, jobId: string): Promise<void> {
    await this.update(
      (e) => e.id === id,
      (e) => ({ ...e, job_id: jobId }),
    );
  }

  /** Correct a reservation to what was actually settled (0 for not_charged / rejected). */
  async settle(match: { id?: string; jobId?: string }, actual: bigint): Promise<void> {
    await this.update(
      (e) =>
        (match.id !== undefined && e.id === match.id) ||
        (match.jobId !== undefined && e.job_id === match.jobId),
      (e) => ({
        ...e,
        actual_base: (actual < BigInt(e.ceiling_base) ? actual : BigInt(e.ceiling_base)).toString(),
      }),
    );
  }

  private async update(pred: (e: LedgerEntry) => boolean, fn: (e: LedgerEntry) => LedgerEntry) {
    await this.locked(async () => {
      const entries = await this.read();
      await this.write(entries.map((e) => (pred(e) ? fn(e) : e)));
    });
  }

  private async read(): Promise<LedgerEntry[]> {
    try {
      const data = JSON.parse(await readFile(this.path, "utf8")) as { entries?: LedgerEntry[] };
      return Array.isArray(data.entries) ? data.entries : [];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      // A corrupt ledger must not silently reset the cap to zero spent.
      throw new Error(`Spend ledger ${this.path} is unreadable; fix or remove it.`);
    }
  }

  /** Atomic replace; entries older than 7 days are pruned. */
  private async write(entries: LedgerEntry[]): Promise<void> {
    const keep = entries.filter((e) => this.now() - Date.parse(e.at) < 7 * DAY_MS);
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, entries: keep }, null, 2), { mode: 0o600 });
    await rename(tmp, this.path);
  }

  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    const lock = `${this.path}.lock`;
    await mkdir(dirname(this.path), { recursive: true });
    for (let i = 0; ; i++) {
      try {
        const h = await open(lock, "wx");
        await h.close();
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        const age = await stat(lock).then(
          (s) => Date.now() - s.mtimeMs,
          () => 0,
        );
        if (age > LOCK_STALE_MS) await rm(lock, { force: true });
        if (i > 400) throw new Error("Spend ledger is locked by another process.");
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    try {
      return await fn();
    } finally {
      await rm(lock, { force: true });
    }
  }
}

function sum(entries: LedgerEntry[], now: number): bigint {
  return entries
    .filter((e) => now - Date.parse(e.at) < DAY_MS)
    .reduce((s, e) => s + BigInt(e.actual_base ?? e.ceiling_base), 0n);
}

const fmt = (b: bigint) => {
  const s = b.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, "") || "0";
};
