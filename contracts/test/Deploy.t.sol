// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Deploy} from "../script/Deploy.s.sol";
import {ExecPodReceiptRegistry} from "../src/ExecPodReceiptRegistry.sol";
import {MockUSDG} from "../src/MockUSDG.sol";
import {Test} from "forge-std/Test.sol";

contract DeployTest is Test {
    address internal owner = makeAddr("owner");
    address internal relayer = makeAddr("relayer");

    /// @dev The script writes deployments/<chainId>.json, which may hold a real deploy record: keep it.
    function _save(string memory path) internal view returns (bool had, string memory saved) {
        had = vm.exists(path);
        if (had) saved = vm.readFile(path);
    }

    function _restore(string memory path, bool had, string memory saved) internal {
        if (had) vm.writeFile(path, saved);
        else vm.removeFile(path);
    }

    function test_deploysRegistryAndMockOnTestnet() public {
        vm.chainId(46630);
        // The only test that touches process env (tests run in parallel).
        vm.setEnv("REGISTRY_OWNER", vm.toString(owner));
        vm.setEnv("RELAYER_ADDRESS", vm.toString(relayer));
        vm.setEnv("DEPLOY_MOCK_USDG", "true");
        (bool had, string memory saved) = _save("./deployments/46630.json");
        (ExecPodReceiptRegistry reg, MockUSDG usdg) = new Deploy().run();
        assertEq(reg.owner(), owner);
        assertTrue(reg.isRelayer(relayer));
        assertEq(usdg.owner(), owner);
        string memory json = vm.readFile("./deployments/46630.json");
        assertEq(vm.parseJsonAddress(json, ".receiptRegistry"), address(reg));
        assertEq(vm.parseJsonAddress(json, ".mockUsdg"), address(usdg));
        _restore("./deployments/46630.json", had, saved);
    }

    function test_refusesMockUsdgOnMainnet() public {
        vm.chainId(4663);
        Deploy d = new Deploy();
        vm.expectRevert(Deploy.MockUsdgOnMainnet.selector);
        d.deploy(owner, relayer, true);
    }

    function test_mainnetRegistryOnly() public {
        vm.chainId(4663);
        (bool had, string memory saved) = _save("./deployments/4663.json");
        (ExecPodReceiptRegistry reg, MockUSDG usdg) = new Deploy().deploy(owner, relayer, false);
        assertTrue(address(reg).code.length > 0);
        assertEq(address(usdg), address(0));
        _restore("./deployments/4663.json", had, saved);
    }
}
