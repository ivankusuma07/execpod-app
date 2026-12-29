import type { ReactNode } from "react";
import { DocsSidebar } from "@/components/docs/sidebar";
import { DocsToc } from "@/components/docs/toc";
import { ChevronIcon } from "@/components/ui/icons";

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[1240px] gap-10 px-6 pt-12 pb-24 lg:grid-cols-[200px_minmax(0,1fr)_200px]">
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <details className="group lg:hidden">
          <summary className="cut-s mb-2 flex cursor-pointer list-none items-center justify-between bg-surface px-4 py-3 text-sm font-medium">
            Docs menu
            <ChevronIcon className="text-muted transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
          </summary>
          <div className="px-1 pt-3">
            <DocsSidebar />
          </div>
        </details>
        <div className="hidden lg:block">
          <DocsSidebar />
        </div>
      </aside>
      <article id="docs-article" className="min-w-0 max-w-[760px]">
        {children}
      </article>
      <aside className="hidden lg:sticky lg:top-24 lg:block lg:self-start">
        <DocsToc />
      </aside>
    </div>
  );
}
