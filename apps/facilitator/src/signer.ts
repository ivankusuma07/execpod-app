import { toFacilitatorEvmSigner } from "@x402/evm";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getChain } from "@execpod/shared";

export function createSigner(opts: {
  chainId: number;
  rpcUrl: string;
  privateKey: Hex;
  confirmationTimeoutMs: number;
}) {
  const chain = getChain(opts.chainId);
  const account = privateKeyToAccount(opts.privateKey);
  const transport = http(opts.rpcUrl, { retryCount: 2, timeout: 20_000 });
  const publicClient = createPublicClient({ chain, transport });
  const walletClient = createWalletClient({ chain, transport, account });

  const signer = toFacilitatorEvmSigner(
    {
      address: account.address,
      // viem's generics are stricter than the x402 signer interface; the shapes are compatible.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      readContract: (args) => publicClient.readContract({ ...args, args: args.args ?? [] } as any),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      verifyTypedData: (args) => publicClient.verifyTypedData(args as any),
      writeContract: (args) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        walletClient.writeContract({ ...args, args: args.args ?? [], chain, account } as any),
      sendTransaction: (args) => walletClient.sendTransaction({ ...args, chain, account }),
      waitForTransactionReceipt: (args) => publicClient.waitForTransactionReceipt(args),
      getCode: (args) => publicClient.getCode(args),
    },
    { confirmationTimeoutMs: opts.confirmationTimeoutMs },
  );
  return { signer, address: account.address, publicClient };
}
