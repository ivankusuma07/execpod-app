"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { shortHex } from "@/lib/format";
import { Button } from "../ui/button";
import { Dot } from "../ui/pill";

const SIZE = "!min-h-10 !px-4 !py-2 !text-sm whitespace-nowrap";

/** The header wallet button in the site's own style; RainbowKit still provides the wallet windows. */
export function HeaderConnect() {
  return (
    <ConnectButton.Custom>
      {({ account, chain, mounted, openAccountModal, openChainModal, openConnectModal }) => {
        // Until the saved wallet is known, keep the space but do not flash "Connect wallet" at connected users.
        if (!mounted || !account || !chain)
          return (
            <Button onClick={openConnectModal} className={`${SIZE} ${mounted ? "" : "invisible"}`}>
              Connect wallet
            </Button>
          );
        if (chain.unsupported)
          return (
            <Button
              onClick={openChainModal}
              variant="ghost"
              className={`${SIZE} !border-amber-line !bg-amber-wash !text-amber`}
            >
              Switch network
            </Button>
          );
        return (
          <Button
            onClick={openAccountModal}
            variant="ghost"
            className={`${SIZE} mono`}
            aria-label={`Wallet ${shortHex(account.address)}`}
          >
            <Dot tone="green" /> {shortHex(account.address)}
          </Button>
        );
      }}
    </ConnectButton.Custom>
  );
}
