"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

type Entry = { id: string; text: string; level: number };

/** "On this page": built from the article's h2/h3 ids after render. */
export function DocsToc() {
  const path = usePathname();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const hs = [...document.querySelectorAll<HTMLElement>("#docs-article h2[id], #docs-article h3[id]")];
    setEntries(
      hs.map((h) => ({
        id: h.id,
        text: h.dataset.toc ?? h.textContent ?? "",
        level: h.tagName === "H3" ? 3 : 2,
      })),
    );
    const io = new IntersectionObserver(
      (es) => {
        const vis = es
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: "-80px 0px -70% 0px" },
    );
    hs.forEach((h) => io.observe(h));
    return () => io.disconnect();
  }, [path]);

  if (entries.length < 2) return null;
  return (
    <nav aria-label="On this page" className="text-[13px]">
      <div className="lbl mb-3">On this page</div>
      <ul className="m-0 flex list-none flex-col gap-1.5 border-l border-line p-0">
        {entries.map((e) => (
          <li key={e.id} className={e.level === 3 ? "pl-6" : "pl-3.5"}>
            <a
              href={`#${e.id}`}
              aria-current={active === e.id ? "location" : undefined}
              className={`-ml-px block border-l py-0.5 pl-2 ${active === e.id ? "border-green text-ink" : "border-transparent text-muted hover:text-ink"}`}
            >
              {e.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
