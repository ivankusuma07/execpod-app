import { defineChain, type Chain } from "viem";

export const robinhoodChain: Chain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
});

export const robinhoodChainTestnet: Chain = defineChain({
  id: 46630,
  name: "Robinhood Chain Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://explorer.testnet.chain.robinhood.com" } },
  testnet: true,
});

export type SupportedChainId = 4663 | 46630;
export const SUPPORTED_CHAINS: Readonly<Record<SupportedChainId, Chain>> = {
  4663: robinhoodChain,
  46630: robinhoodChainTestnet,
};

export function isSupportedChainId(id: number): id is SupportedChainId {
  return id === 4663 || id === 46630;
}

export function getChain(id: number): Chain {
  if (!isSupportedChainId(id)) throw new Error(`Unsupported chainId ${id}`);
  return SUPPORTED_CHAINS[id];
}

/** CAIP-2 network id used in x402 requirements, e.g. "eip155:46630". */
export const caip2 = (chainId: number) => `eip155:${chainId}` as const;

const HEX_RE = /^0x[0-9a-fA-F]+$/;

/** Blockscout links are built from validated hex only (Section 15). */
export function blockscoutUrl(chainId: number, kind: "tx" | "address", value: string): string {
  if (!HEX_RE.test(value)) throw new Error("invalid hex");
  return `${getChain(chainId).blockExplorers!.default.url}/${kind}/${value}`;
}
