/**
 * Offline round trip through the official x402 upto implementation:
 * client signs a Permit2 witness for the ceiling → facilitator verifies → settles less than the ceiling.
 * Chain reads/writes are stubbed; signature checks use real viem EIP-712 verification.
 */
import { describe, expect, it } from "vitest";
import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentRequirements } from "@x402/core/types";
import { UptoEvmScheme as UptoClient } from "@x402/evm/upto/client";
import { UptoEvmScheme as UptoFacilitator } from "@x402/evm/upto/facilitator";
import { encodeAbiParameters, toFunctionSelector, verifyTypedData, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as const;
const PAYTO = "0x2000000000000000000000000000000000000002" as const;
const NETWORK = "eip155:46630" as const;
const CEILING = 500_000n;
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;
const CONTRACTS = new Set(
  [USDG, "0x000000000022D473030F116dDEE9F6B43aC78BA3", "0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002"].map(
    (a) => a.toLowerCase(),
  ),
);

const SEL = {
  PERMIT2: toFunctionSelector("PERMIT2()"),
  balanceOf: toFunctionSelector("balanceOf(address)"),
  allowance: toFunctionSelector("allowance(address,address)"),
};

/** Minimal Multicall3.tryAggregate for the diagnostic reads the verifier makes. */
function tryAggregate(calls: { callData: Hex }[], state: { allowance: bigint; balance: bigint }) {
  return calls.map(({ callData }) => {
    const sel = callData.slice(0, 10);
    if (sel === SEL.PERMIT2)
      return { success: true, returnData: encodeAbiParameters([{ type: "address" }], [PERMIT2]) };
    if (sel === SEL.balanceOf)
      return { success: true, returnData: encodeAbiParameters([{ type: "uint256" }], [state.balance]) };
    if (sel === SEL.allowance)
      return { success: true, returnData: encodeAbiParameters([{ type: "uint256" }], [state.allowance]) };
    return { success: false, returnData: "0x" as Hex };
  });
}

function stubSigner(facilitatorAddr: Hex, state: { allowance: bigint; balance: bigint }) {
  const writes: { functionName: string; args: readonly unknown[] }[] = [];
  const signer = {
    getAddresses: () => [facilitatorAddr] as const,
    address: facilitatorAddr,
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      const ok = state.allowance >= CEILING && state.balance >= CEILING;
      // eth_call of proxy.settle(...) reverts on chain when allowance or balance is short.
      if (functionName === "settle" || functionName === "settleWithPermit") {
        if (!ok) throw new Error("execution reverted");
        return undefined;
      }
      if (functionName === "tryAggregate") return tryAggregate(args![1] as { callData: Hex }[], state);
      throw new Error(`unexpected read ${functionName}`);
    },
    verifyTypedData: (args: Parameters<typeof verifyTypedData>[0]) => verifyTypedData(args),
    writeContract: async (args: { functionName: string; args: readonly unknown[] }) => {
      writes.push(args);
      return ("0x" + "ee".repeat(32)) as Hex;
    },
    sendTransaction: async () => ("0x" + "ee".repeat(32)) as Hex,
    waitForTransactionReceipt: async () => ({ status: "success", logs: [] }),
    // Contracts (token, Permit2, proxy) have code; the payer is a plain EOA.
    getCode: async ({ address }: { address: Hex }) =>
      (CONTRACTS.has(address.toLowerCase()) ? "0x60806040" : "0x") as Hex,
  };
  return { signer, writes };
}

async function setup(state = { allowance: 2n ** 255n, balance: 10_000_000n }) {
  const payer = privateKeyToAccount(generatePrivateKey());
  const facilitatorAccount = privateKeyToAccount(generatePrivateKey());
  const { signer, writes } = stubSigner(facilitatorAccount.address, state);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fac = new x402Facilitator().register(NETWORK, new UptoFacilitator(signer as any));
  const requirements: PaymentRequirements = {
    scheme: "upto",
    network: NETWORK,
    amount: "500000",
    asset: USDG,
    payTo: PAYTO,
    maxTimeoutSeconds: 720,
    extra: { name: "Global Dollar", version: "1", facilitatorAddress: facilitatorAccount.address },
  };
  const client = new UptoClient(payer);
  const created = await client.createPaymentPayload(2, requirements);
  const payload = { x402Version: 2, accepted: requirements, payload: created.payload };
  return { fac, payload, requirements, payer, writes, facilitatorAccount };
}

describe("x402 upto round trip (official libraries)", () => {
  it("signs a Permit2 witness for the ceiling with the facilitator bound in", async () => {
    const { payload, payer, facilitatorAccount } = await setup();
    const auth = (payload.payload as { permit2Authorization: Record<string, unknown> })
      .permit2Authorization as {
      from: string;
      permitted: { token: string; amount: string };
      spender: string;
      witness: { to: string; facilitator: string };
    };
    expect(auth.from).toBe(payer.address);
    expect(auth.permitted).toEqual({ token: USDG, amount: "500000" });
    expect(auth.spender.toLowerCase()).toBe("0x4020a4f3b7b90cca423b9fabcc0ce57c6c240002");
    expect(auth.witness.to).toBe(PAYTO);
    expect(auth.witness.facilitator).toBe(facilitatorAccount.address);
  });

  it("verifies, then settles an actual amount below the ceiling", async () => {
    const { fac, payload, requirements, writes, payer } = await setup();
    const v = await fac.verify(payload, requirements);
    expect(v).toMatchObject({ isValid: true, payer: payer.address });

    const s = await fac.settle(payload, { ...requirements, amount: "2815" });
    expect(s).toMatchObject({ success: true, amount: "2815" });
    expect(writes).toHaveLength(1);
    expect(writes[0]!.functionName).toBe("settle");
    expect(writes[0]!.args[1]).toBe(2815n);
  });

  it("settles 0 without sending a transaction", async () => {
    const { fac, payload, requirements, writes } = await setup();
    const s = await fac.settle(payload, { ...requirements, amount: "0" });
    expect(s).toMatchObject({ success: true, transaction: "", amount: "0" });
    expect(writes).toHaveLength(0);
  });

  it("refuses to settle above the signed ceiling", async () => {
    const { fac, payload, requirements, writes } = await setup();
    const s = await fac.settle(payload, { ...requirements, amount: "500001" });
    expect(s.success).toBe(false);
    expect(writes).toHaveLength(0);
  });

  it("flags a missing Permit2 allowance", async () => {
    const { fac, payload, requirements } = await setup({ allowance: 0n, balance: 10_000_000n });
    const v = await fac.verify(payload, requirements);
    expect(v.isValid).toBe(false);
    expect(v.invalidReason).toBe("permit2_allowance_required");
  });

  it("flags insufficient balance", async () => {
    const { fac, payload, requirements } = await setup({ allowance: 2n ** 255n, balance: 1n });
    const v = await fac.verify(payload, requirements);
    expect(v).toMatchObject({ isValid: false, invalidReason: "permit2_insufficient_balance" });
  });

  it("rejects a tampered ceiling", async () => {
    const { fac, payload, requirements } = await setup();
    const p = structuredClone(payload) as typeof payload;
    (
      p.payload as { permit2Authorization: { permitted: { amount: string } } }
    ).permit2Authorization.permitted.amount = "900000";
    const v = await fac.verify(p, { ...requirements, amount: "900000" });
    expect(v.isValid).toBe(false);
  });
});
