import { connectorsForWallets, getDefaultConfig } from "@rainbow-me/rainbowkit";
import { injectedWallet } from "@rainbow-me/rainbowkit/wallets";
import { createConfig, http } from "wagmi";
import type { Chain } from "viem";
import { env } from "./env";

const chain = { ...env.chain, rpcUrls: { default: { http: [env.rpcUrl] } } } as const satisfies Chain;
const transports = { [chain.id]: http(env.rpcUrl) };

/**
 * Only the configured chain is offered. Without a WalletConnect project id we fall back to injected
 * browser wallets rather than shipping a fake id.
 */
export const wagmiConfig = env.walletConnectProjectId
  ? getDefaultConfig({
      appName: "ExecPod",
      projectId: env.walletConnectProjectId,
      chains: [chain],
      transports,
      ssr: true,
    })
  : createConfig({
      chains: [chain],
      transports,
      ssr: true,
      connectors: connectorsForWallets([{ groupName: "Installed", wallets: [injectedWallet] }], {
        appName: "ExecPod",
        projectId: "unset",
      }),
    });

export const appChain = chain;
