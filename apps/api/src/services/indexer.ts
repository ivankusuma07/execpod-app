import { eq } from "drizzle-orm";
import { createPublicClient, hexToString, http, parseEventLogs, type Address, type Hex } from "viem";
import { getChain, receiptRegistryAbi } from "@execpod/shared";
import type { Db } from "../db/client.js";
import { indexerState, receiptsIndex } from "../db/schema.js";
import type { Logger } from "./orchestrator.js";

const CHUNK = 5_000n;

/**
 * Tails JobReceiptRecorded with a block-range backfill on start (Section 8.2). Polls getLogs, which
 * behaves like watchContractEvent but resumes from the last indexed block after restarts.
 */
export class Indexer {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly client;
  private readonly name: string;

  constructor(
    private readonly o: {
      db: Db;
      chainId: number;
      rpcUrl: string;
      registry: Address;
      deployBlock: bigint;
      log: Logger;
    },
  ) {
    this.client = createPublicClient({
      chain: getChain(o.chainId),
      transport: http(o.rpcUrl, { retryCount: 2 }),
    });
    this.name = `receipts:${o.chainId}:${o.registry.toLowerCase()}`;
  }

  start(intervalMs = 5_000): void {
    const tick = () => {
      if (this.running) return;
      this.running = true;
      void this.syncOnce()
        .catch((e) => this.o.log.warn({ err: String(e).slice(0, 200) }, "indexer sync failed"))
        .finally(() => (this.running = false));
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async syncOnce(): Promise<number> {
    const [state] = await this.o.db.select().from(indexerState).where(eq(indexerState.name, this.name));
    let from = state ? state.lastBlock + 1n : this.o.deployBlock;
    const head = await this.client.getBlockNumber();
    let inserted = 0;
    while (from <= head) {
      const to = from + CHUNK - 1n < head ? from + CHUNK - 1n : head;
      const logs = await this.client.getLogs({ address: this.o.registry, fromBlock: from, toBlock: to });
      const events = parseEventLogs({ abi: receiptRegistryAbi, eventName: "JobReceiptRecorded", logs });
      const times = new Map<bigint, Date>();
      for (const ev of events) {
        if (!times.has(ev.blockNumber)) {
          const b = await this.client.getBlock({ blockNumber: ev.blockNumber });
          times.set(ev.blockNumber, new Date(Number(b.timestamp) * 1000));
        }
        const a = ev.args;
        const r = await this.o.db
          .insert(receiptsIndex)
          .values({
            jobId: a.jobId,
            chainId: this.o.chainId,
            blockNumber: ev.blockNumber,
            logIndex: ev.logIndex,
            txHash: ev.transactionHash,
            requester: a.requester.toLowerCase() as Hex,
            templateIdHash: a.templateId,
            status: a.status,
            inputHash: a.inputHash,
            outputHash: a.outputHash,
            paymentTx: a.paymentTx,
            durationMs: a.durationMs,
            costBase: a.costUsdg,
            gpuType: hexToString(a.gpuType, { size: 32 }).replace(/\0+$/, ""),
            recordedAt: times.get(ev.blockNumber)!,
          })
          .onConflictDoNothing()
          .returning({ jobId: receiptsIndex.jobId });
        inserted += r.length;
      }
      await this.o.db
        .insert(indexerState)
        .values({ name: this.name, lastBlock: to })
        .onConflictDoUpdate({ target: indexerState.name, set: { lastBlock: to, updatedAt: new Date() } });
      from = to + 1n;
    }
    return inserted;
  }
}
