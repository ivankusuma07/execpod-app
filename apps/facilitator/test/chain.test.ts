/**
 * Opt-in, read-only check against the real Robinhood Chain (RUN_CHAIN_TESTS=1).
 * A fresh, empty wallet signs a real upto payload for mainnet USDG; the official facilitator scheme
 * verifies it through the deployed Permit2 proxy + Multicall3 using eth_call only. No transaction is sent.
 */
import { describe, expect, it } from "vitest";
import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentRequirements } from "@x402/core/types";
import { UptoEvmScheme as UptoClient } from "@x402/evm/upto/client";
import { UptoEvmScheme as UptoFacilitator } from "@x402/evm/upto/facilitator";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSigner } from "../src/signer.js";

const run = process.env.RUN_CHAIN_TESTS === "1";

describe.skipIf(!run)("real chain: upto verify on Robinhood Chain mainnet (read-only)", () => {
  it("diagnoses an empty wallet as insufficient balance via the deployed proxy", async () => {
    const { signer, address } = createSigner({
      chainId: 4663,
      rpcUrl: process.env.RPC_URL_MAINNET ?? "https://rpc.mainnet.chain.robinhood.com",
      privateKey: generatePrivateKey(), // never funded; verify is eth_call only
      confirmationTimeoutMs: 10_000,
    });
    const fac = new x402Facilitator().register("eip155:4663", new UptoFacilitator(signer));
    const requirements: PaymentRequirements = {
      scheme: "upto",
      network: "eip155:4663",
      amount: "500000",
      asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
      payTo: "0x2000000000000000000000000000000000000002",
      maxTimeoutSeconds: 1200,
      extra: { name: "Global Dollar", version: "1", facilitatorAddress: address },
    };
    const payer = privateKeyToAccount(generatePrivateKey());
    const created = await new UptoClient(payer).createPaymentPayload(2, requirements);
    const v = await fac.verify(
      { x402Version: 2, accepted: requirements, payload: created.payload },
      requirements,
    );
    expect(v).toMatchObject({
      isValid: false,
      invalidReason: "permit2_insufficient_balance",
      payer: payer.address,
    });
  }, 60_000);
});
