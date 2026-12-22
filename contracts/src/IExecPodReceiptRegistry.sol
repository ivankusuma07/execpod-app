// SPDX-License-Identifier: MIT
// NOTICE: Unaudited minimal receipt registry. Holds zero user funds.
pragma solidity ^0.8.24;

/// @title ExecPod receipt registry interface (Section 10 of the dev brief)
/// @notice Write-once public receipts for metered GPU jobs. Payments never touch this contract:
///         USDG moves payer -> revenue wallet through Permit2; `paymentTx` links the two.
interface IExecPodReceiptRegistry {
    enum JobStatus {
        None,
        Completed,
        Timeout
    }

    struct Receipt {
        address requester;
        JobStatus status;
        uint64 recordedAt; // set by the contract; any caller value is ignored
        bytes32 templateId; // keccak256("batch-inference@1.0.0")
        bytes32 inputHash; // keccak256(raw input bytes)
        bytes32 outputHash; // keccak256(output artifact bytes)
        bytes32 paymentTx; // USDG settlement tx hash
        uint32 durationMs;
        uint96 costUsdg; // 6-decimal base units
        bytes32 gpuType; // bytes32("L4")
    }

    event JobReceiptRecorded(
        bytes32 indexed jobId,
        address indexed requester,
        bytes32 indexed templateId,
        JobStatus status,
        bytes32 inputHash,
        bytes32 outputHash,
        bytes32 paymentTx,
        uint32 durationMs,
        uint96 costUsdg,
        bytes32 gpuType
    );
    event RelayerUpdated(address indexed relayer, bool allowed);

    error NotRelayer();
    error DuplicateJob(bytes32 jobId);
    error InvalidReceipt();
    error ZeroAddress();
    error RenounceDisabled();

    function recordReceipt(bytes32 jobId, Receipt calldata r) external;
    function receipts(bytes32 jobId) external view returns (Receipt memory);
    function exists(bytes32 jobId) external view returns (bool);
    function setRelayer(address relayer, bool allowed) external;
}
