// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MockUSDG} from "../src/MockUSDG.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {Test} from "forge-std/Test.sol";

/// @dev Minimal ERC-1271 wallet: valid iff its owner EOA signed the digest.
contract Wallet1271 is IERC1271 {
    address internal immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 digest, bytes calldata sig) external view returns (bytes4) {
        (bytes32 r, bytes32 s) = abi.decode(sig[:64], (bytes32, bytes32));
        return
            ecrecover(digest, uint8(sig[64]), r, s) == signer ? IERC1271.isValidSignature.selector : bytes4(0);
    }
}

contract MockUSDGTest is Test {
    MockUSDG internal usdg;
    address internal owner = makeAddr("owner");
    uint256 internal alicePk = 0xA11CE;
    address internal alice = vm.addr(alicePk);
    address internal bob = makeAddr("bob");

    bytes32 internal constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    uint256 internal constant T0 = 1_800_000_000;

    function setUp() public {
        vm.warp(T0);
        usdg = new MockUSDG(owner);
        vm.prank(owner);
        usdg.mint(alice, 1_000e6);
    }

    function _digest(bytes32 structHash) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", usdg.DOMAIN_SEPARATOR(), structHash));
    }

    function _signAuth(
        uint256 pk,
        bytes32 typehash,
        address from,
        address to,
        uint256 value,
        uint256 after_,
        uint256 before_,
        bytes32 nonce
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        return vm.sign(pk, _digest(keccak256(abi.encode(typehash, from, to, value, after_, before_, nonce))));
    }

    // ---- metadata / domain parity with mainnet USDG ----

    function test_metadataMatchesMainnetDomain() public view {
        assertEq(usdg.name(), "Global Dollar");
        assertEq(usdg.symbol(), "USDG");
        assertEq(usdg.decimals(), 6);
        assertEq(usdg.NOTICE(), "Test only, no value");
        (, string memory name, string memory version, uint256 chainId, address verifying,,) =
            usdg.eip712Domain();
        assertEq(name, "Global Dollar");
        assertEq(version, "1");
        assertEq(chainId, block.chainid);
        assertEq(verifying, address(usdg));
        bytes32 expected = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Global Dollar"),
                keccak256("1"),
                block.chainid,
                address(usdg)
            )
        );
        assertEq(usdg.DOMAIN_SEPARATOR(), expected);
    }

    // ---- faucet / mint ----

    function test_faucet_oncePer24h() public {
        vm.prank(bob);
        usdg.faucet();
        assertEq(usdg.balanceOf(bob), 100e6);

        uint256 availableAt = usdg.lastFaucetAt(bob) + 24 hours; // read before prank, which the next call consumes
        vm.warp(T0 + 24 hours - 1);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MockUSDG.FaucetCooldown.selector, availableAt));
        usdg.faucet();

        vm.warp(T0 + 24 hours);
        vm.prank(bob);
        usdg.faucet();
        assertEq(usdg.balanceOf(bob), 200e6);
    }

    function test_faucet_isPerAddress() public {
        vm.prank(bob);
        usdg.faucet();
        vm.prank(alice);
        usdg.faucet();
        assertEq(usdg.balanceOf(alice), 1_100e6);
    }

    function test_mint_onlyOwner() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bob));
        usdg.mint(bob, 1);
    }

    // ---- EIP-2612 ----

    function test_permit() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(alicePk, _digest(keccak256(abi.encode(PERMIT_TYPEHASH, alice, bob, 5e6, 0, deadline))));
        usdg.permit(alice, bob, 5e6, deadline, v, r, s);
        assertEq(usdg.allowance(alice, bob), 5e6);
        assertEq(usdg.nonces(alice), 1);
        vm.expectRevert(); // replay: nonce consumed
        usdg.permit(alice, bob, 5e6, deadline, v, r, s);
    }

    // ---- EIP-3009 ----

    function test_transferWithAuthorization() public {
        bytes32 nonce = keccak256("n1");
        bytes32 th = usdg.TRANSFER_WITH_AUTHORIZATION_TYPEHASH();
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(alicePk, th, alice, bob, 7e6, 0, block.timestamp + 60, nonce);
        vm.expectEmit(true, true, false, false, address(usdg));
        emit MockUSDG.AuthorizationUsed(alice, nonce);
        vm.prank(makeAddr("anyRelayer"));
        usdg.transferWithAuthorization(alice, bob, 7e6, 0, block.timestamp + 60, nonce, v, r, s);
        assertEq(usdg.balanceOf(bob), 7e6);
        assertTrue(usdg.authorizationState(alice, nonce));

        vm.expectRevert(MockUSDG.AuthorizationAlreadyUsed.selector);
        usdg.transferWithAuthorization(alice, bob, 7e6, 0, block.timestamp + 60, nonce, v, r, s);
    }

    function test_transferWithAuthorization_window() public {
        bytes32 th = usdg.TRANSFER_WITH_AUTHORIZATION_TYPEHASH();
        uint256 t = T0;
        (uint8 v, bytes32 r, bytes32 s) = _signAuth(alicePk, th, alice, bob, 1, t, t + 60, bytes32(0));
        vm.expectRevert(MockUSDG.AuthorizationNotYetValid.selector);
        usdg.transferWithAuthorization(alice, bob, 1, t, t + 60, bytes32(0), v, r, s);
        vm.warp(t + 60);
        vm.expectRevert(MockUSDG.AuthorizationExpired.selector);
        usdg.transferWithAuthorization(alice, bob, 1, t, t + 60, bytes32(0), v, r, s);
        vm.warp(t + 30);
        usdg.transferWithAuthorization(alice, bob, 1, t, t + 60, bytes32(0), v, r, s);
        assertEq(usdg.balanceOf(bob), 1);
    }

    function test_transferWithAuthorization_rejectsTamperedAmountAndWrongSigner() public {
        bytes32 th = usdg.TRANSFER_WITH_AUTHORIZATION_TYPEHASH();
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(alicePk, th, alice, bob, 1e6, 0, block.timestamp + 60, bytes32(0));
        vm.expectRevert(MockUSDG.InvalidAuthorizationSignature.selector);
        usdg.transferWithAuthorization(alice, bob, 2e6, 0, block.timestamp + 60, bytes32(0), v, r, s);
        (v, r, s) = _signAuth(0xB0B, th, alice, bob, 1e6, 0, block.timestamp + 60, bytes32(0));
        vm.expectRevert(MockUSDG.InvalidAuthorizationSignature.selector);
        usdg.transferWithAuthorization(alice, bob, 1e6, 0, block.timestamp + 60, bytes32(0), v, r, s);
    }

    function test_transferWithAuthorization_bytesSignatureErc1271() public {
        Wallet1271 wallet = new Wallet1271(alice);
        vm.prank(owner);
        usdg.mint(address(wallet), 10e6);
        bytes32 th = usdg.TRANSFER_WITH_AUTHORIZATION_TYPEHASH();
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(alicePk, th, address(wallet), bob, 3e6, 0, block.timestamp + 60, bytes32("w"));
        usdg.transferWithAuthorization(
            address(wallet), bob, 3e6, 0, block.timestamp + 60, bytes32("w"), abi.encodePacked(r, s, v)
        );
        assertEq(usdg.balanceOf(bob), 3e6);
    }

    function test_receiveWithAuthorization_onlyPayee() public {
        bytes32 th = usdg.RECEIVE_WITH_AUTHORIZATION_TYPEHASH();
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(alicePk, th, alice, bob, 4e6, 0, block.timestamp + 60, bytes32("r"));
        vm.expectRevert(MockUSDG.CallerMustBePayee.selector);
        usdg.receiveWithAuthorization(alice, bob, 4e6, 0, block.timestamp + 60, bytes32("r"), v, r, s);
        vm.prank(bob);
        usdg.receiveWithAuthorization(alice, bob, 4e6, 0, block.timestamp + 60, bytes32("r"), v, r, s);
        assertEq(usdg.balanceOf(bob), 4e6);
    }

    function test_receiveWithAuthorization_typehashIsDistinct() public {
        // A TransferWithAuthorization signature must not be usable as ReceiveWithAuthorization.
        bytes32 th = usdg.TRANSFER_WITH_AUTHORIZATION_TYPEHASH();
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(alicePk, th, alice, bob, 1, 0, block.timestamp + 60, bytes32("x"));
        vm.prank(bob);
        vm.expectRevert(MockUSDG.InvalidAuthorizationSignature.selector);
        usdg.receiveWithAuthorization(alice, bob, 1, 0, block.timestamp + 60, bytes32("x"), v, r, s);
    }

    function test_cancelAuthorization() public {
        bytes32 nonce = bytes32("c");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            alicePk, _digest(keccak256(abi.encode(usdg.CANCEL_AUTHORIZATION_TYPEHASH(), alice, nonce)))
        );
        vm.expectEmit(true, true, false, false, address(usdg));
        emit MockUSDG.AuthorizationCanceled(alice, nonce);
        usdg.cancelAuthorization(alice, nonce, v, r, s);
        assertTrue(usdg.authorizationState(alice, nonce));
        vm.expectRevert(MockUSDG.AuthorizationAlreadyUsed.selector);
        usdg.cancelAuthorization(alice, nonce, v, r, s);

        bytes32 th = usdg.TRANSFER_WITH_AUTHORIZATION_TYPEHASH();
        (v, r, s) = _signAuth(alicePk, th, alice, bob, 1, 0, block.timestamp + 60, nonce);
        vm.expectRevert(MockUSDG.AuthorizationAlreadyUsed.selector);
        usdg.transferWithAuthorization(alice, bob, 1, 0, block.timestamp + 60, nonce, v, r, s);
    }

    function test_cancelAuthorization_rejectsWrongSigner() public {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            0xB0B, _digest(keccak256(abi.encode(usdg.CANCEL_AUTHORIZATION_TYPEHASH(), alice, bytes32("c"))))
        );
        vm.expectRevert(MockUSDG.InvalidAuthorizationSignature.selector);
        usdg.cancelAuthorization(alice, bytes32("c"), v, r, s);
    }

    function testFuzz_transferWithAuthorization(uint96 value, bytes32 nonce, uint32 window) public {
        vm.assume(window > 0);
        vm.assume(value <= 1_000e6);
        bytes32 th = usdg.TRANSFER_WITH_AUTHORIZATION_TYPEHASH();
        uint256 before_ = block.timestamp + window;
        (uint8 v, bytes32 r, bytes32 s) = _signAuth(alicePk, th, alice, bob, value, 0, before_, nonce);
        usdg.transferWithAuthorization(alice, bob, value, 0, before_, nonce, v, r, s);
        assertEq(usdg.balanceOf(bob), value);
        assertEq(usdg.balanceOf(alice), 1_000e6 - uint256(value));
    }
}
