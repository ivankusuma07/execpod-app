import type { ReactNode } from "react";
import { PageTransition } from "@/components/site/page-transition";

/** Between docs pages only the article animates; the sidebar stays still. */
export default function Template({ children }: { children: ReactNode }) {
  return (
    <PageTransition>
      <div>{children}</div>
    </PageTransition>
  );
}
