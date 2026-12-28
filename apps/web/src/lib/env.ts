import { ADDRESSES } from "@execpod/shared/addresses";
import { getChain, isSupportedChainId, type SupportedChainId } from "@execpod/shared/chains";
import type { Address } from "viem";

/**
 * Public, build-time configuration (Section 5). Each NEXT_PUBLIC_* is referenced literally so
 * Next inlines it. Nothing secret belongs here: these values ship to every browser.
 */
const raw = {
  chainId: process.env.NEXT_PUBLIC_CHAIN_ID,
  rpcUrl: process.env.NEXT_PUBLIC_RPC_URL,
  blockscoutUrl: process.env.NEXT_PUBLIC_BLOCKSCOUT_URL,
  registry: process.env.NEXT_PUBLIC_RECEIPT_REGISTRY_ADDRESS,
  usdg: process.env.NEXT_PUBLIC_USDG_ADDRESS,
  apiBaseUrl: process.env.NEXT_PUBLIC_API_BASE_URL,
  walletConnectProjectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
  siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
  token: process.env.NEXT_PUBLIC_TOKEN_ADDRESS,
  tokenSymbol: process.env.NEXT_PUBLIC_TOKEN_SYMBOL,
  xUrl: process.env.NEXT_PUBLIC_X_URL,
  telegramUrl: process.env.NEXT_PUBLIC_TELEGRAM_URL,
};

// .env.example uses [PLACEHOLDER] values; treat them as unset.
for (const k of Object.keys(raw) as (keyof typeof raw)[]) if (raw[k]?.startsWith("[")) raw[k] = undefined;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const addr = (v: string | undefined): Address | null => (v && ADDRESS_RE.test(v) ? (v as Address) : null);
const url = (v: string | undefined): string | null => {
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? v.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
};

const chainIdNum = Number(raw.chainId ?? 46630);
const chainId: SupportedChainId = isSupportedChainId(chainIdNum) ? chainIdNum : 46630;
const chain = getChain(chainId);

export const env = {
  chainId,
  chain,
  chainName: chain.name,
  isTestnet: chainId === 46630,
  rpcUrl: url(raw.rpcUrl) ?? chain.rpcUrls.default.http[0]!,
  blockscoutUrl: url(raw.blockscoutUrl) ?? chain.blockExplorers!.default.url,
  /** null until deployed: the UI then shows [CONTRACT_ADDRESS] rather than inventing one. */
  registry: addr(raw.registry) ?? ADDRESSES[chainId].receiptRegistry,
  usdg: addr(raw.usdg) ?? ADDRESSES[chainId].usdg,
  /** Token contract on the site's own chain. null hides the token section and the footer symbol. */
  token: addr(raw.token),
  /** Token symbol without the dollar sign. Shown only together with `token`. */
  tokenSymbol: /^[A-Za-z0-9]{1,12}$/.test(raw.tokenSymbol ?? "") ? raw.tokenSymbol! : null,
  apiBaseUrl: url(raw.apiBaseUrl) ?? "http://localhost:8787",
  walletConnectProjectId: raw.walletConnectProjectId || null,
  siteUrl: url(raw.siteUrl) ?? "http://localhost:3000",
  xUrl: url(raw.xUrl),
  telegramUrl: url(raw.telegramUrl),
} as const;

/** The MCP package as published (npm scope still TBD, Section 20). */
export const MCP_PACKAGE = "execpod-mcp";

const HEX_RE = /^0x[0-9a-fA-F]+$/;

/** Blockscout links are built from validated hex only (Section 15). */
export function explorerUrl(kind: "tx" | "address" | "block", value: string | number): string | null {
  const v = String(value);
  if (kind === "block" ? !/^\d+$/.test(v) : !HEX_RE.test(v)) return null;
  return `${env.blockscoutUrl}/${kind}/${v}`;
}
