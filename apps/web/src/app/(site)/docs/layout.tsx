import type { ReactNode } from "react";
import { DocsSidebar } from "@/components/docs/sidebar";
import { DocsToc } from "@/components/docs/toc";

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[1240px] gap-10 px-6 pt-12 pb-24 lg:grid-cols-[200px_minmax(0,1fr)_200px]">
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <details className="group lg:hidden">
          <summary className="cut-s mb-2 cursor-pointer list-none bg-surface px-4 py-3 text-sm font-medium">
            Docs menu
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
