"use client";

import Link from "next/link";
import { prefetchFor } from "@/lib/prefetch";
import { usePathname } from "next/navigation";

export const NAV = [
  { href: "/playground", label: "Playground" },
  { href: "/explorer", label: "Receipt Explorer" },
  { href: "/#templates", label: "Templates" },
  { href: "/docs", label: "Docs" },
] as const;

function isActive(path: string, href: string) {
  if (href.startsWith("/#")) return false;
  if (href === "/explorer") return path === "/explorer" || path.startsWith("/receipts");
  return path === href || path.startsWith(href + "/");
}

export function NavLinks() {
  const path = usePathname() ?? "/";
  return (
    <div className="hidden flex-1 flex-wrap justify-center gap-7 text-sm min-[761px]:flex">
      {NAV.map((n) => {
        const on = isActive(path, n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            prefetch={prefetchFor(n.href)}
            aria-current={on ? "page" : undefined}
            className={`pb-1 ${on ? "font-medium text-ink shadow-[inset_0_-2px_0_#22C55E]" : "text-muted"}`}
          >
            {n.label}
          </Link>
        );
      })}
    </div>
  );
}

/** No-JS disclosure menu for narrow screens (the inline links hide below 760px). */
export function MobileNav() {
  const path = usePathname() ?? "/";
  return (
    <details className="relative min-[761px]:hidden">
      <summary
        className="flex size-9 items-center justify-center rounded-lg border border-line bg-surface"
        aria-label="Menu"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </summary>
      <nav
        aria-label="Mobile"
        className="absolute right-0 z-20 mt-2 flex w-56 flex-col rounded-lg border border-line bg-surface p-2 shadow-sm"
      >
        {NAV.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            prefetch={prefetchFor(n.href)}
            aria-current={isActive(path, n.href) ? "page" : undefined}
            className="rounded-md px-3 py-2.5 text-[15px] text-ink hover:bg-wash"
          >
            {n.label}
          </Link>
        ))}
      </nav>
    </details>
  );
}
