"use client";

import "@rainbow-me/rainbowkit/styles.css";
import { lightTheme, RainbowKitProvider } from "@rainbow-me/rainbowkit";
import type { ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { appChain, wagmiConfig } from "@/lib/wagmi";

const theme = lightTheme({
  accentColor: "#22C55E",
  accentColorForeground: "#0B0F0C",
  borderRadius: "small",
  fontStack: "system",
  overlayBlur: "none",
});

export function WalletProviders({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <RainbowKitProvider theme={theme} initialChain={appChain} modalSize="compact">
        {children}
      </RainbowKitProvider>
    </WagmiProvider>
  );
}
