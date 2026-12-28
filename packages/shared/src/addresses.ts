import type { Address } from "viem";
import type { SupportedChainId } from "./chains.js";

export interface ChainAddresses {
  permit2: Address;
  uptoPermit2Proxy: Address;
  /** Real USDG on mainnet; our own MockUSDG on testnet (Section 10.1). null until deployed. */
  usdg: Address | null;
  receiptRegistry: Address | null;
}

/** Permit2 and the x402 upto proxy were confirmed with eth_getCode on both chains (2026-12-21). */
export const ADDRESSES: Record<SupportedChainId, ChainAddresses> = {
  4663: {
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    uptoPermit2Proxy: "0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002",
    usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    // Mainnet deploy of 2026-12-28, block 148211412: contracts/deployments/4663.json.
    receiptRegistry: "0x050d2A7956186bA2A4f3171304F7c9DE9F26acc8",
  },
  // Testnet deploy of 2026-12-22, block 167815850: contracts/deployments/46630.json.
  46630: {
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    uptoPermit2Proxy: "0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002",
    usdg: "0xec42B212c0A11e67374238Fd2733A4E29104b1d1",
    receiptRegistry: "0xc76f3Ad90627035caAE826E4B961e1843CE1f1A7",
  },
};

/** USDG EIP-712 domain. version()/eip712Domain() are reported to revert, so it is hard-coded. */
export const USDG_EIP712 = { name: "Global Dollar", version: "1" } as const;
