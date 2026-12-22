"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";

export function HeaderConnect() {
  return (
    <ConnectButton chainStatus="icon" accountStatus="address" showBalance={false} label="Connect Wallet" />
  );
}
