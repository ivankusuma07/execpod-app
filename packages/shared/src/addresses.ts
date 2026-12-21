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
    receiptRegistry: null,
  },
  46630: {
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    uptoPermit2Proxy: "0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002",
    usdg: null,
    receiptRegistry: null,
  },
};

/** USDG EIP-712 domain. version()/eip712Domain() are reported to revert, so it is hard-coded. */
export const USDG_EIP712 = { name: "Global Dollar", version: "1" } as const;
