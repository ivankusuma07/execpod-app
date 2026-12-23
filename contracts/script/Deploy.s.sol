// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ExecPodReceiptRegistry} from "../src/ExecPodReceiptRegistry.sol";
import {MockUSDG} from "../src/MockUSDG.sol";
import {Script, console2} from "forge-std/Script.sol";

/// @notice Deploys ExecPodReceiptRegistry (and MockUSDG on testnet/local only).
/// Env:
///   REGISTRY_OWNER    owner of the registry (a multisig is recommended)          required
///   RELAYER_ADDRESS   initial relayer (the API's RELAYER_PRIVATE_KEY address)     required
///   DEPLOY_MOCK_USDG  true to also deploy MockUSDG (refused on mainnet 4663)     default false
/// The signer comes from the CLI (`--account <keystore>` or `--ledger`), never from this script.
/// Writes deployments/<chainId>.json.
contract Deploy is Script {
    uint256 internal constant MAINNET = 4663;

    error MockUsdgOnMainnet();

    function run() external returns (ExecPodReceiptRegistry, MockUSDG) {
        return deploy(
            vm.envAddress("REGISTRY_OWNER"),
            vm.envAddress("RELAYER_ADDRESS"),
            vm.envOr("DEPLOY_MOCK_USDG", false)
        );
    }

    function deploy(address owner, address relayer, bool deployMock)
        public
        returns (ExecPodReceiptRegistry registry, MockUSDG usdg)
    {
        if (deployMock && block.chainid == MAINNET) revert MockUsdgOnMainnet();

        vm.startBroadcast();
        registry = new ExecPodReceiptRegistry(owner, relayer);
        if (deployMock) usdg = new MockUSDG(owner);
        vm.stopBroadcast();

        console2.log("chainId", block.chainid);
        console2.log("ExecPodReceiptRegistry", address(registry));
        if (deployMock) console2.log("MockUSDG", address(usdg));

        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        // On Arbitrum chains (Robinhood Chain included) block.number is the parent chain's block, not the L2
        // block the indexer scans. Replace deployBlock with the registry tx's blockNumber from broadcast/ (README).
        vm.serializeUint(key, "deployBlock", block.number);
        vm.serializeAddress(key, "owner", owner);
        vm.serializeAddress(key, "relayer", relayer);
        if (deployMock) vm.serializeAddress(key, "mockUsdg", address(usdg));
        string memory json = vm.serializeAddress(key, "receiptRegistry", address(registry));
        vm.writeJson(json, string.concat("./deployments/", vm.toString(block.chainid), ".json"));
    }
}
