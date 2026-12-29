import type { ReactNode } from "react";
import { Footer } from "@/components/site/footer";
import { Header } from "@/components/site/header";
import { PageTransition } from "@/components/site/page-transition";
import { HeaderConnect } from "@/components/wallet/connect";
import { WalletProviders } from "@/components/wallet/providers";

/**
 * Pages that can use a wallet. The landing, explorer and docs never load the wallet libraries.
 * The outer transition covers arriving from and leaving to those pages: RainbowKit wraps its children in
 * a <div>, and React only plays enter/exit for a transition with no element above it.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <PageTransition>
      <WalletProviders>
        <Header action={<HeaderConnect />} />
        {children}
        <Footer />
      </WalletProviders>
    </PageTransition>
  );
}
