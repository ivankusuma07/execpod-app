import type { ReactNode } from "react";
import { env } from "@/lib/env";
import { LinkButton } from "../ui/button";
import { XLogo } from "../ui/icons";
import { Dot } from "../ui/pill";
import { Logo } from "./logo";
import { MobileNav, NavLinks } from "./nav-links";

export function NetworkBadge() {
  return (
    <span className="mono hidden items-center gap-2 rounded-full border border-line px-3 py-1.5 text-xs whitespace-nowrap text-muted lg:flex">
      <Dot tone={env.isTestnet ? "amber" : "green"} />
      {env.chainName}
    </span>
  );
}

/** `action` replaces the default Launch Playground button (wallet pages pass Connect wallet, and leave out the X link). */
export function Header({ action }: { action?: ReactNode }) {
  return (
    <header className="site-header sticky top-0 z-10 border-b border-line bg-[rgba(243,245,241,0.92)] backdrop-blur-[2px]">
      <nav
        aria-label="Main"
        className="mx-auto flex max-w-[1240px] items-center justify-between gap-6 px-6 py-3.5 max-[359px]:gap-3 max-[359px]:px-4"
      >
        {/* Equal sides keep the links centred, whatever button a page has on the right. */}
        <div className="flex flex-1">
          <Logo />
        </div>
        <NavLinks />
        <div className="flex min-h-10 flex-1 items-center justify-end gap-3">
          <NetworkBadge />
          {env.xUrl && !action ? (
            <a
              href={env.xUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="ExecPod on X"
              className="hidden size-10 items-center justify-center rounded-md border border-line bg-surface min-[521px]:flex"
            >
              <XLogo />
            </a>
          ) : null}
          {action ?? (
            <LinkButton href="/playground" className="!min-h-10 !px-4 !py-2 !text-sm whitespace-nowrap">
              <span>
                <span className="max-[520px]:hidden">Launch </span>Playground
              </span>
            </LinkButton>
          )}
          <MobileNav />
        </div>
      </nav>
    </header>
  );
}
