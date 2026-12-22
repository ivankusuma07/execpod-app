import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getChain, receiptRegistryAbi } from "@execpod/shared";

export interface ReceiptInput {
  jobId: Hex;
  requester: Address;
  status: 1 | 2; // Completed | Timeout
  templateId: Hex;
  inputHash: Hex;
  outputHash: Hex;
  paymentTx: Hex;
  durationMs: number;
  costUsdg: bigint;
  gpuType: Hex;
}

export interface Relayer {
  /** Returns the receipt tx hash. Idempotent: an existing receipt is reported, not rewritten. */
  record(r: ReceiptInput): Promise<{ tx: Hex | null; alreadyRecorded: boolean }>;
}

export function viemRelayer(o: {
  chainId: number;
  rpcUrl: string;
  privateKey: Hex;
  registry: Address;
}): Relayer {
  const chain = getChain(o.chainId);
  const transport = http(o.rpcUrl, { retryCount: 2, timeout: 20_000 });
  const account = privateKeyToAccount(o.privateKey);
  const pub = createPublicClient({ chain, transport });
  const wallet = createWalletClient({ chain, transport, account });
  return {
    async record(r) {
      const exists = await pub.readContract({
        address: o.registry,
        abi: receiptRegistryAbi,
        functionName: "exists",
        args: [r.jobId],
      });
      if (exists) return { tx: null, alreadyRecorded: true };
      const receipt = {
        requester: r.requester,
        status: r.status,
        recordedAt: 0n, // set by the contract
        templateId: r.templateId,
        inputHash: r.inputHash,
        outputHash: r.outputHash,
        paymentTx: r.paymentTx,
        durationMs: r.durationMs,
        costUsdg: r.costUsdg,
        gpuType: r.gpuType,
      };
      const { request } = await pub.simulateContract({
        address: o.registry,
        abi: receiptRegistryAbi,
        functionName: "recordReceipt",
        args: [r.jobId, receipt],
        account,
      });
      const tx = await wallet.writeContract(request);
      const rc = await pub.waitForTransactionReceipt({ hash: tx, timeout: 90_000 });
      if (rc.status !== "success") throw new Error("recordReceipt reverted");
      return { tx, alreadyRecorded: false };
    },
  };
}
