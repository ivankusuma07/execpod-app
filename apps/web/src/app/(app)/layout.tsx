import type { ReactNode } from "react";
import { Footer } from "@/components/site/footer";
import { Header } from "@/components/site/header";
import { HeaderConnect } from "@/components/wallet/connect";
import { WalletProviders } from "@/components/wallet/providers";

/** Pages that can use a wallet. The landing, explorer and docs never load the wallet libraries. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <WalletProviders>
      <Header action={<HeaderConnect />} />
      <main id="main">{children}</main>
      <Footer />
    </WalletProviders>
  );
}
