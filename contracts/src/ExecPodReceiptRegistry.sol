// SPDX-License-Identifier: MIT
// NOTICE: Unaudited minimal receipt registry. Holds zero user funds.
pragma solidity ^0.8.24;

import {IExecPodReceiptRegistry} from "./IExecPodReceiptRegistry.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title ExecPodReceiptRegistry
/// @notice UNAUDITED. Zero custody: no payable functions, no receive/fallback, no token logic.
///         Relayers append write-once receipts; nothing can update or delete one.
///         A receipt proves what ExecPod's relayer attested, not that the computation was correct.
contract ExecPodReceiptRegistry is IExecPodReceiptRegistry, Ownable2Step, Pausable {
    mapping(bytes32 jobId => Receipt) private _receipts;

    /// @notice Addresses allowed to call `recordReceipt`. A set, so keys can rotate without downtime.
    mapping(address relayer => bool allowed) public isRelayer;

    /// @notice Number of receipts ever recorded (== number of JobReceiptRecorded events).
    uint256 public receiptCount;

    constructor(address initialOwner, address initialRelayer) Ownable(initialOwner) {
        if (initialRelayer != address(0)) _setRelayer(initialRelayer, true);
    }

    modifier onlyRelayer() {
        if (!isRelayer[msg.sender]) revert NotRelayer();
        _;
    }

    /// @inheritdoc IExecPodReceiptRegistry
    function recordReceipt(bytes32 jobId, Receipt calldata r) external whenNotPaused onlyRelayer {
        if (
            jobId == bytes32(0) || r.requester == address(0) || r.templateId == bytes32(0)
                || r.status == JobStatus.None || r.durationMs == 0
        ) revert InvalidReceipt();
        Receipt storage slot = _receipts[jobId];
        if (slot.status != JobStatus.None) revert DuplicateJob(jobId);

        slot.requester = r.requester;
        slot.status = r.status;
        // forge-lint: disable-next-line(unsafe-typecast) uint64 seconds overflow in ~584 billion years
        slot.recordedAt = uint64(block.timestamp);
        slot.templateId = r.templateId;
        slot.inputHash = r.inputHash;
        slot.outputHash = r.outputHash;
        slot.paymentTx = r.paymentTx;
        slot.durationMs = r.durationMs;
        slot.costUsdg = r.costUsdg;
        slot.gpuType = r.gpuType;
        unchecked {
            ++receiptCount;
        }

        emit JobReceiptRecorded(
            jobId,
            r.requester,
            r.templateId,
            r.status,
            r.inputHash,
            r.outputHash,
            r.paymentTx,
            r.durationMs,
            r.costUsdg,
            r.gpuType
        );
    }

    /// @inheritdoc IExecPodReceiptRegistry
    function receipts(bytes32 jobId) external view returns (Receipt memory) {
        return _receipts[jobId];
    }

    /// @inheritdoc IExecPodReceiptRegistry
    function exists(bytes32 jobId) external view returns (bool) {
        return _receipts[jobId].status != JobStatus.None;
    }

    /// @inheritdoc IExecPodReceiptRegistry
    function setRelayer(address relayer, bool allowed) external onlyOwner {
        _setRelayer(relayer, allowed);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @dev An ownerless registry could never rotate a leaked relayer key, so renouncing is disabled.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    function _setRelayer(address relayer, bool allowed) private {
        if (relayer == address(0)) revert ZeroAddress();
        // forge-lint: disable-next-line(missing-events-access-control) RelayerUpdated is emitted below
        isRelayer[relayer] = allowed;
        emit RelayerUpdated(relayer, allowed);
    }
}
