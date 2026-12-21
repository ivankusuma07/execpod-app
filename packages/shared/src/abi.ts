/**
 * ExecPodReceiptRegistry ABI (Section 10). Hand-written from the interface in the brief;
 * Phase 3 replaces it with the Foundry build output and a test asserts they match.
 */
const receiptComponents = [
  { name: "requester", type: "address" },
  { name: "status", type: "uint8" },
  { name: "recordedAt", type: "uint64" },
  { name: "templateId", type: "bytes32" },
  { name: "inputHash", type: "bytes32" },
  { name: "outputHash", type: "bytes32" },
  { name: "paymentTx", type: "bytes32" },
  { name: "durationMs", type: "uint32" },
  { name: "costUsdg", type: "uint96" },
  { name: "gpuType", type: "bytes32" },
] as const;

export const receiptRegistryAbi = [
  {
    type: "function",
    name: "recordReceipt",
    stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "bytes32" },
      { name: "r", type: "tuple", components: receiptComponents },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "receipts",
    stateMutability: "view",
    inputs: [{ name: "jobId", type: "bytes32" }],
    outputs: [{ name: "", type: "tuple", components: receiptComponents }],
  },
  {
    type: "function",
    name: "exists",
    stateMutability: "view",
    inputs: [{ name: "jobId", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "setRelayer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "relayer", type: "address" },
      { name: "allowed", type: "bool" },
    ],
    outputs: [],
  },
  {
    type: "event",
    name: "JobReceiptRecorded",
    anonymous: false,
    inputs: [
      { name: "jobId", type: "bytes32", indexed: true },
      { name: "requester", type: "address", indexed: true },
      { name: "templateId", type: "bytes32", indexed: true },
      { name: "status", type: "uint8", indexed: false },
      { name: "inputHash", type: "bytes32", indexed: false },
      { name: "outputHash", type: "bytes32", indexed: false },
      { name: "paymentTx", type: "bytes32", indexed: false },
      { name: "durationMs", type: "uint32", indexed: false },
      { name: "costUsdg", type: "uint96", indexed: false },
      { name: "gpuType", type: "bytes32", indexed: false },
    ],
  },
  {
    type: "event",
    name: "RelayerUpdated",
    anonymous: false,
    inputs: [
      { name: "relayer", type: "address", indexed: true },
      { name: "allowed", type: "bool", indexed: false },
    ],
  },
  { type: "error", name: "NotRelayer", inputs: [] },
  { type: "error", name: "DuplicateJob", inputs: [{ name: "jobId", type: "bytes32" }] },
  { type: "error", name: "InvalidReceipt", inputs: [] },
] as const;

/** Solidity enum JobStatus { None, Completed, Timeout }. */
export const RECEIPT_STATUS = { None: 0, Completed: 1, Timeout: 2 } as const;
