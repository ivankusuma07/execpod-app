// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ExecPodReceiptRegistry} from "../src/ExecPodReceiptRegistry.sol";
import {IExecPodReceiptRegistry as I} from "../src/IExecPodReceiptRegistry.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Test, Vm} from "forge-std/Test.sol";

contract ExecPodReceiptRegistryTest is Test {
    ExecPodReceiptRegistry internal reg;
    address internal owner = makeAddr("owner");
    address internal relayer = makeAddr("relayer");
    address internal stranger = makeAddr("stranger");
    bytes32 internal constant JOB = keccak256("job-1");

    event JobReceiptRecorded(
        bytes32 indexed jobId,
        address indexed requester,
        bytes32 indexed templateId,
        I.JobStatus status,
        bytes32 inputHash,
        bytes32 outputHash,
        bytes32 paymentTx,
        uint32 durationMs,
        uint96 costUsdg,
        bytes32 gpuType
    );
    event RelayerUpdated(address indexed relayer, bool allowed);

    function setUp() public {
        vm.warp(1_800_000_000);
        reg = new ExecPodReceiptRegistry(owner, relayer);
    }

    function _receipt() internal pure returns (I.Receipt memory) {
        return I.Receipt({
            requester: address(0xA11CE),
            status: I.JobStatus.Completed,
            recordedAt: 0,
            templateId: keccak256("batch-inference@1.0.0"),
            inputHash: keccak256("input"),
            outputHash: keccak256("output"),
            paymentTx: keccak256("tx"),
            durationMs: 12_400,
            costUsdg: 2815,
            gpuType: bytes32("L4")
        });
    }

    // ---- constructor ----

    function test_constructor_setsOwnerAndRelayer() public view {
        assertEq(reg.owner(), owner);
        assertTrue(reg.isRelayer(relayer));
        assertEq(reg.receiptCount(), 0);
    }

    function test_constructor_withoutRelayer() public {
        ExecPodReceiptRegistry r = new ExecPodReceiptRegistry(owner, address(0));
        assertFalse(r.isRelayer(address(0)));
    }

    function test_constructor_revertsOnZeroOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new ExecPodReceiptRegistry(address(0), relayer);
    }

    // ---- recordReceipt ----

    function test_record_storesEmitsAndReturnsIdenticalStruct() public {
        I.Receipt memory r = _receipt();
        r.recordedAt = 123; // caller value must be ignored
        vm.expectEmit(true, true, true, true, address(reg));
        emit JobReceiptRecorded(
            JOB,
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
        vm.prank(relayer);
        reg.recordReceipt(JOB, r);

        I.Receipt memory got = reg.receipts(JOB);
        r.recordedAt = uint64(block.timestamp);
        assertEq(keccak256(abi.encode(got)), keccak256(abi.encode(r)));
        assertTrue(reg.exists(JOB));
        assertEq(reg.receiptCount(), 1);
    }

    function test_record_timeoutStatus() public {
        I.Receipt memory r = _receipt();
        r.status = I.JobStatus.Timeout;
        vm.prank(relayer);
        reg.recordReceipt(JOB, r);
        assertEq(uint8(reg.receipts(JOB).status), uint8(I.JobStatus.Timeout));
    }

    function test_unknownJob_isEmpty() public view {
        assertFalse(reg.exists(JOB));
        I.Receipt memory got = reg.receipts(JOB);
        assertEq(got.requester, address(0));
        assertEq(uint8(got.status), 0);
    }

    function test_record_revertsOnDuplicate() public {
        vm.startPrank(relayer);
        reg.recordReceipt(JOB, _receipt());
        I.Receipt memory other = _receipt();
        other.costUsdg = 1;
        vm.expectRevert(abi.encodeWithSelector(I.DuplicateJob.selector, JOB));
        reg.recordReceipt(JOB, other);
        vm.stopPrank();
        assertEq(reg.receipts(JOB).costUsdg, 2815, "first write is final");
    }

    function test_record_revertsForNonRelayer() public {
        vm.prank(stranger);
        vm.expectRevert(I.NotRelayer.selector);
        reg.recordReceipt(JOB, _receipt());
        vm.prank(owner); // the owner is not implicitly a relayer
        vm.expectRevert(I.NotRelayer.selector);
        reg.recordReceipt(JOB, _receipt());
    }

    function test_record_revertsOnZeroJobId() public {
        vm.prank(relayer);
        vm.expectRevert(I.InvalidReceipt.selector);
        reg.recordReceipt(bytes32(0), _receipt());
    }

    function test_record_revertsOnZeroRequester() public {
        I.Receipt memory r = _receipt();
        r.requester = address(0);
        vm.prank(relayer);
        vm.expectRevert(I.InvalidReceipt.selector);
        reg.recordReceipt(JOB, r);
    }

    function test_record_revertsOnZeroTemplate() public {
        I.Receipt memory r = _receipt();
        r.templateId = bytes32(0);
        vm.prank(relayer);
        vm.expectRevert(I.InvalidReceipt.selector);
        reg.recordReceipt(JOB, r);
    }

    function test_record_revertsOnStatusNone() public {
        I.Receipt memory r = _receipt();
        r.status = I.JobStatus.None;
        vm.prank(relayer);
        vm.expectRevert(I.InvalidReceipt.selector);
        reg.recordReceipt(JOB, r);
    }

    function test_record_revertsOnZeroDuration() public {
        I.Receipt memory r = _receipt();
        r.durationMs = 0;
        vm.prank(relayer);
        vm.expectRevert(I.InvalidReceipt.selector);
        reg.recordReceipt(JOB, r);
    }

    function test_record_revertsOnOutOfRangeStatus() public {
        bytes memory data = abi.encodeCall(ExecPodReceiptRegistry.recordReceipt, (JOB, _receipt()));
        // status is the 2nd word of the struct, after jobId (word 0) and requester (word 1)
        assembly {
            mstore(add(data, add(32, add(4, 64))), 3)
        }
        vm.prank(relayer);
        (bool ok,) = address(reg).call(data);
        assertFalse(ok, "enum out of range must not decode");
        assertFalse(reg.exists(JOB));
    }

    // ---- relayers ----

    function test_setRelayer_addAndRemoveByOwner() public {
        vm.expectEmit(true, false, false, true, address(reg));
        emit RelayerUpdated(stranger, true);
        vm.prank(owner);
        reg.setRelayer(stranger, true);
        assertTrue(reg.isRelayer(stranger));
        vm.prank(stranger);
        reg.recordReceipt(JOB, _receipt());

        vm.expectEmit(true, false, false, true, address(reg));
        emit RelayerUpdated(stranger, false);
        vm.prank(owner);
        reg.setRelayer(stranger, false);
        vm.prank(stranger);
        vm.expectRevert(I.NotRelayer.selector);
        reg.recordReceipt(keccak256("job-2"), _receipt());
    }

    function test_setRelayer_rotationKeepsBothValidUntilRemoved() public {
        address next = makeAddr("next");
        vm.prank(owner);
        reg.setRelayer(next, true);
        assertTrue(reg.isRelayer(relayer) && reg.isRelayer(next));
    }

    function test_setRelayer_onlyOwner() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        reg.setRelayer(stranger, true);
    }

    function test_setRelayer_revertsOnZero() public {
        vm.prank(owner);
        vm.expectRevert(I.ZeroAddress.selector);
        reg.setRelayer(address(0), true);
    }

    // ---- ownership ----

    function test_ownership_isTwoStep() public {
        address next = makeAddr("multisig");
        vm.prank(owner);
        reg.transferOwnership(next);
        assertEq(reg.owner(), owner, "not transferred until accepted");
        assertEq(reg.pendingOwner(), next);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        reg.acceptOwnership();

        vm.prank(next);
        reg.acceptOwnership();
        assertEq(reg.owner(), next);

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, owner));
        reg.setRelayer(stranger, true);
    }

    function test_renounceOwnership_isDisabled() public {
        vm.prank(owner);
        vm.expectRevert(I.RenounceDisabled.selector);
        reg.renounceOwnership();
        assertEq(reg.owner(), owner);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        reg.renounceOwnership();
    }

    // ---- pause ----

    function test_pause_blocksRecording() public {
        vm.prank(owner);
        reg.pause();
        vm.prank(relayer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        reg.recordReceipt(JOB, _receipt());
        assertTrue(reg.paused());

        vm.prank(owner);
        reg.unpause();
        vm.prank(relayer);
        reg.recordReceipt(JOB, _receipt());
        assertTrue(reg.exists(JOB));
    }

    function test_pause_onlyOwner() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        reg.pause();
        vm.prank(owner);
        reg.pause();
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        reg.unpause();
    }

    function test_pause_doesNotHideExistingReceipts() public {
        vm.prank(relayer);
        reg.recordReceipt(JOB, _receipt());
        vm.prank(owner);
        reg.pause();
        assertTrue(reg.exists(JOB));
        assertEq(reg.receipts(JOB).durationMs, 12_400);
    }

    // ---- zero custody ----

    function test_rejectsEth_plainTransfer() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(reg).call{value: 1 wei}("");
        assertFalse(ok);
        assertEq(address(reg).balance, 0);
    }

    function test_rejectsEth_unknownSelector() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(reg).call{value: 1 wei}(hex"deadbeef");
        assertFalse(ok);
    }

    function test_rejectsEth_withRecordCall() public {
        vm.deal(relayer, 1 ether);
        vm.prank(relayer);
        (bool ok,) = address(reg).call{value: 1 wei}(
            abi.encodeCall(ExecPodReceiptRegistry.recordReceipt, (JOB, _receipt()))
        );
        assertFalse(ok, "recordReceipt is not payable");
        assertEq(address(reg).balance, 0);
    }

    // ---- fuzz ----

    function testFuzz_roundTrip(bytes32 jobId, I.Receipt memory r, uint8 statusSeed, uint64 ts) public {
        vm.assume(
            jobId != bytes32(0) && r.requester != address(0) && r.templateId != bytes32(0)
                && r.durationMs != 0
        );
        r.status = statusSeed % 2 == 0 ? I.JobStatus.Completed : I.JobStatus.Timeout;
        vm.warp(ts);
        uint64 callerRecordedAt = r.recordedAt;

        vm.recordLogs();
        vm.prank(relayer);
        reg.recordReceipt(jobId, r);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[1], jobId);

        r.recordedAt = ts;
        assertEq(keccak256(abi.encode(reg.receipts(jobId))), keccak256(abi.encode(r)));
        if (callerRecordedAt != ts) assertTrue(reg.receipts(jobId).recordedAt != callerRecordedAt);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(I.DuplicateJob.selector, jobId));
        reg.recordReceipt(jobId, r);
    }

    function testFuzz_onlyRelayersWrite(address caller) public {
        vm.assume(caller != relayer);
        vm.prank(caller);
        vm.expectRevert(I.NotRelayer.selector);
        reg.recordReceipt(JOB, _receipt());
    }
}
