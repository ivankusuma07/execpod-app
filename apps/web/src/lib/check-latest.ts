import type { ReceiptCheck } from "@execpod/sdk";
import { listReceipts, type Receipt } from "./api";
import { readClient } from "./sdk";

/**
 * Checks the newest receipt from the visitor's own browser: the same comparison as the receipt page.
 * Loaded only when someone asks for it (see VerifyLive), because it brings viem and Zod with it.
 */
export async function checkLatest(): Promise<{ receipt: Receipt; checks: ReceiptCheck[] } | null> {
  const receipt = (await listReceipts({ limit: 1 })).receipts[0];
  if (!receipt) return null;
  return { receipt, checks: (await readClient.verifyReceipt(receipt.job_id)).checks };
}
