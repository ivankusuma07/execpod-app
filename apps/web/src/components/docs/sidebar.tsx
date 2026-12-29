"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { DOCS_NAV } from "@/lib/docs-nav";

export function DocsSidebar() {
  const path = usePathname();
  return (
    <nav aria-label="Docs" className="text-sm">
      {DOCS_NAV.map((g) => (
        <div key={g.group} className="mb-6">
          <div className="lbl mb-2.5">{g.group}</div>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {g.items.map((i) => {
              const on = path === i.href;
              return (
                <li key={i.href}>
                  <Link
                    onClick={(e) => e.currentTarget.closest("details")?.removeAttribute("open")}
                    href={i.href}
                    aria-current={on ? "page" : undefined}
                    className={`block rounded-md px-2.5 py-1.5 ${on ? "bg-green-wash font-medium text-ink" : "text-muted hover:text-ink"}`}
                  >
                    {i.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
