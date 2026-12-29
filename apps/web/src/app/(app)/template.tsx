import type { ReactNode } from "react";
import { PageTransition } from "@/components/site/page-transition";

/** A template remounts on every page change, which is what plays the transition. */
export default function Template({ children }: { children: ReactNode }) {
  return (
    <PageTransition>
      <main id="main">{children}</main>
    </PageTransition>
  );
}
