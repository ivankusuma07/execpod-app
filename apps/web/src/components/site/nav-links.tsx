"use client";

import Link from "next/link";
import { prefetchFor } from "@/lib/prefetch";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

export const NAV = [
  { href: "/playground", label: "Playground" },
  { href: "/explorer", label: "Receipt Explorer" },
  { href: "/docs", label: "Docs" },
] as const;

function isActive(path: string, href: string) {
  if (href === "/explorer") return path === "/explorer" || path.startsWith("/receipts");
  return path === href || path.startsWith(href + "/");
}

export function NavLinks() {
  const path = usePathname() ?? "/";
  const router = useRouter();
  return (
    <div className="hidden flex-1 flex-wrap justify-center gap-7 text-sm min-[761px]:flex">
      {NAV.map((n) => {
        const on = isActive(path, n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            prefetch={prefetchFor(n.href)}
            // Heavy routes are not prefetched from the viewport; start on hover so the click feels instant.
            onMouseEnter={() => router.prefetch(n.href)}
            aria-current={on ? "page" : undefined}
            className={`relative pb-1 ${on ? "font-medium text-ink" : "text-muted"}`}
          >
            {n.label}
            {on ? <span aria-hidden="true" className="nav-underline" /> : null}
          </Link>
        );
      })}
    </div>
  );
}

/** Disclosure menu for narrow screens (the inline links hide below 760px). It opens without JavaScript too. */
export function MobileNav() {
  const path = usePathname() ?? "/";
  const menu = useRef<HTMLDetailsElement>(null);
  const close = () => {
    if (menu.current) menu.current.open = false;
  };
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !menu.current?.open) return;
      close();
      menu.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <details ref={menu} className="group relative min-[761px]:hidden">
      <summary
        className="flex size-9 items-center justify-center rounded-lg border border-line bg-surface group-open:border-line-strong"
        aria-label="Menu"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            className="group-open:hidden"
            d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            className="hidden group-open:block"
            d="m4 4 8 8m0-8-8 8"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </summary>
      <nav
        aria-label="Mobile"
        className="absolute right-0 z-20 mt-2 flex w-56 flex-col rounded-lg border border-line-strong bg-surface p-1.5 shadow-[0_12px_32px_-8px_rgba(11,15,12,0.22)] motion-safe:animate-pop"
      >
        {NAV.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            prefetch={prefetchFor(n.href)}
            aria-current={isActive(path, n.href) ? "page" : undefined}
            onClick={close}
            className={`rounded-md px-3 py-2.5 text-[15px] text-ink hover:bg-wash ${
              isActive(path, n.href) ? "bg-green-wash font-medium" : ""
            }`}
          >
            {n.label}
          </Link>
        ))}
      </nav>
    </details>
  );
}
