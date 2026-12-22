import { encodeAbiParameters, keccak256, stringToHex, toBytes, type Address, type Hex } from "viem";

/** Decision 8: jobId = keccak256(abi.encode(chainId, requester, permit2Nonce)). */
export function computeJobId(chainId: number, requester: Address, permit2Nonce: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "uint256" }],
      [BigInt(chainId), requester, permit2Nonce],
    ),
  );
}

/** Decision 7: keccak256 over the exact canonical bytes. */
export function hashBytes(data: Uint8Array | string): Hex {
  return keccak256(typeof data === "string" ? toBytes(data) : data);
}

/** On-chain templateId = keccak256("batch-inference@1.0.0"). */
export function templateIdHash(versionTag: string): Hex {
  return keccak256(toBytes(versionTag));
}

/** On-chain gpuType = bytes32("AMPERE_24"), right-padded. */
export function gpuTypeBytes32(gpu: string): Hex {
  if (gpu.length === 0 || gpu.length > 32) throw new Error("gpu label must be 1-32 bytes");
  return stringToHex(gpu, { size: 32 });
}
