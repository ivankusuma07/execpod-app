import { type ReactNode, ViewTransition } from "react";

/**
 * Fades the old page out and the new one in on link navigation (styles in globals.css). Browsers without
 * view transitions, and browser Back/Forward, switch pages instantly.
 */
export function PageTransition({ children }: { children: ReactNode }) {
  return (
    <ViewTransition enter="page" exit="page" default="none">
      {children}
    </ViewTransition>
  );
}
