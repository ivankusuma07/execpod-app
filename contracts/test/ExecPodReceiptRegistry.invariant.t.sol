// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ExecPodReceiptRegistry} from "../src/ExecPodReceiptRegistry.sol";
import {IExecPodReceiptRegistry as I} from "../src/IExecPodReceiptRegistry.sol";
import {Test, Vm} from "forge-std/Test.sol";

/// @dev Drives the registry with random relayer writes (including duplicates and invalid receipts),
///      random non-relayer writes, pauses and relayer rotation, and keeps ghost state.
contract RegistryHandler is Test {
    ExecPodReceiptRegistry public immutable reg;
    address public immutable owner;
    address[] internal relayers;

    uint256 public events; // JobReceiptRecorded events observed
    uint256 public unpausedValidAttempts; // valid relayer writes tried while unpaused
    bytes32[] public jobIds;
    mapping(bytes32 => bytes32) public firstWrite; // keccak of the receipt as first stored

    bytes32 internal constant EVENT_SIG = keccak256(
        "JobReceiptRecorded(bytes32,address,bytes32,uint8,bytes32,bytes32,bytes32,uint32,uint96,bytes32)"
    );

    constructor(ExecPodReceiptRegistry reg_, address owner_, address relayer_) {
        reg = reg_;
        owner = owner_;
        relayers.push(relayer_);
    }

    /// @dev Valid receipt (duplicates are frequent because the id space is small).
    function record(uint256 relayerSeed, uint256 jobSeed, I.Receipt memory r, uint8 statusSeed) external {
        if (r.requester == address(0)) r.requester = address(0xA11CE);
        if (r.templateId == bytes32(0)) r.templateId = keccak256("embedding@1.0.0");
        if (r.durationMs == 0) r.durationMs = 1;
        r.status = statusSeed % 2 == 0 ? I.JobStatus.Completed : I.JobStatus.Timeout;
        if (!reg.paused()) unpausedValidAttempts++;
        _record(relayerSeed, keccak256(abi.encode(jobSeed % 64)), r);
    }

    /// @dev Receipt with one required field zeroed: must never be stored.
    function recordInvalid(uint256 relayerSeed, uint256 jobSeed, I.Receipt memory r, uint8 which) external {
        r.status = I.JobStatus.Completed;
        if (r.requester == address(0)) r.requester = address(0xA11CE);
        if (r.templateId == bytes32(0)) r.templateId = keccak256("embedding@1.0.0");
        if (r.durationMs == 0) r.durationMs = 1;
        which %= 4;
        if (which == 0) r.requester = address(0);
        else if (which == 1) r.templateId = bytes32(0);
        else if (which == 2) r.durationMs = 0;
        else r.status = I.JobStatus.None;
        bytes32 jobId = keccak256(abi.encode(jobSeed % 64));
        bool existed = reg.exists(jobId);
        _record(relayerSeed, jobId, r);
        assertEq(reg.exists(jobId), existed, "invalid receipt was stored");
    }

    function _record(uint256 relayerSeed, bytes32 jobId, I.Receipt memory r) internal {
        address relayer = relayers[relayerSeed % relayers.length];
        vm.recordLogs();
        vm.prank(relayer);
        try reg.recordReceipt(jobId, r) {
            assertEq(firstWrite[jobId], bytes32(0), "second write succeeded");
            jobIds.push(jobId);
            firstWrite[jobId] = keccak256(abi.encode(reg.receipts(jobId)));
        } catch {}
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == EVENT_SIG) events++;
        }
    }

    function recordAsStranger(address caller, bytes32 jobId, I.Receipt memory r) external {
        if (reg.isRelayer(caller)) return;
        vm.prank(caller);
        try reg.recordReceipt(jobId, r) {
            revert("non-relayer wrote a receipt");
        } catch {}
    }

    function togglePause() external {
        vm.startPrank(owner);
        reg.paused() ? reg.unpause() : reg.pause();
        vm.stopPrank();
    }

    function addRelayer(address next) external {
        if (next == address(0)) return;
        vm.prank(owner);
        reg.setRelayer(next, true);
        relayers.push(next);
    }

    function jobCount() external view returns (uint256) {
        return jobIds.length;
    }
}

contract ExecPodReceiptRegistryInvariantTest is Test {
    ExecPodReceiptRegistry internal reg;
    RegistryHandler internal handler;

    function setUp() public {
        address owner = makeAddr("owner");
        address relayer = makeAddr("relayer");
        reg = new ExecPodReceiptRegistry(owner, relayer);
        handler = new RegistryHandler(reg, owner, relayer);
        targetContract(address(handler));
    }

    function invariant_receiptCountEqualsEventCount() public view {
        assertEq(reg.receiptCount(), handler.events());
        assertEq(reg.receiptCount(), handler.jobCount());
    }

    function invariant_receiptsAreWriteOnce() public view {
        uint256 n = handler.jobCount();
        for (uint256 i; i < n; i++) {
            bytes32 id = handler.jobIds(i);
            assertTrue(reg.exists(id));
            assertEq(keccak256(abi.encode(reg.receipts(id))), handler.firstWrite(id));
        }
    }

    /// @dev Guards against a vacuous pass: a valid write while unpaused either stores a receipt or hits an
    ///      id that already has one, so any run that tried one must have recorded something. Runs that
    ///      never tried one (paused early, or only invalid and stranger calls) are legitimately empty.
    function afterInvariant() public view {
        if (handler.unpausedValidAttempts() > 0) {
            assertGt(handler.jobCount(), 0, "no receipt was ever recorded");
        }
    }

    function invariant_holdsNoEth() public view {
        assertEq(address(reg).balance, 0);
    }
}
