import type { ReactNode } from "react";
import { env } from "@/lib/env";
import { LinkButton } from "../ui/button";
import { XLogo } from "../ui/icons";
import { Dot } from "../ui/pill";
import { Logo } from "./logo";
import { MobileNav, NavLinks } from "./nav-links";

export function NetworkBadge() {
  return (
    <span className="mono hidden items-center gap-2 rounded-full border border-line px-3 py-1.5 text-xs text-muted min-[521px]:flex">
      <Dot tone={env.isTestnet ? "amber" : "green"} />
      {env.chainName}
    </span>
  );
}

/** `action` replaces the default Launch Playground button (wallet pages pass Connect Wallet). */
export function Header({ action }: { action?: ReactNode }) {
  return (
    <header className="site-header sticky top-0 z-10 border-b border-line bg-[rgba(243,245,241,0.92)] backdrop-blur-[2px]">
      <nav
        aria-label="Main"
        className="mx-auto flex max-w-[1240px] items-center justify-between gap-6 px-6 py-3.5"
      >
        <Logo />
        <NavLinks />
        <div className="flex min-h-10 items-center gap-3">
          <NetworkBadge />
          {env.xUrl ? (
            <a
              href={env.xUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="ExecPod on X"
              className="hidden size-9 items-center justify-center rounded-lg border border-line bg-surface min-[521px]:flex"
            >
              <XLogo />
            </a>
          ) : null}
          {action ?? (
            <LinkButton href="/playground" className="!min-h-10 !px-4 !py-2.5 !text-sm">
              Launch Playground
            </LinkButton>
          )}
          <MobileNav />
        </div>
      </nav>
    </header>
  );
}
