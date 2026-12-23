"use client";

import { useEffect } from "react";

/**
 * Plays the `.reveal` / `.reveal-zoom` entrance animations (globals.css) once, when each element first
 * scrolls into view. Until this runs, nothing is hidden: the server-rendered page is fully visible, and
 * it stays that way without JavaScript, without IntersectionObserver, or with reduced motion.
 */
export function ScrollReveal() {
  useEffect(() => {
    if (!("IntersectionObserver" in window)) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const els = Array.from(document.querySelectorAll<HTMLElement>(".reveal, .reveal-zoom"));
    // Already on screen: show at once, so arming the animation cannot make them flicker.
    for (const el of els) if (el.getBoundingClientRect().top < window.innerHeight) el.classList.add("is-in");
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.add("is-in");
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    for (const el of els) if (!el.classList.contains("is-in")) io.observe(el);
    document.documentElement.classList.add("reveal-armed");
    return () => {
      io.disconnect();
      document.documentElement.classList.remove("reveal-armed");
    };
  }, []);
  return null;
}
