/** Contract ABIs come straight from the Foundry build (see scripts/gen-abi.mjs). */
export { mockUsdgAbi, receiptRegistryAbi } from "./abi.generated.js";

/** Solidity enum JobStatus { None, Completed, Timeout }. */
export const RECEIPT_STATUS = { None: 0, Completed: 1, Timeout: 2 } as const;
