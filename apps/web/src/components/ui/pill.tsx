import type { ReactNode } from "react";

const TONES = {
  neutral: "bg-wash text-muted",
  green: "bg-[rgba(34,197,94,0.12)] text-green-ink",
  amber: "bg-[rgba(180,83,9,0.10)] text-amber-ink",
  red: "bg-[rgba(220,38,38,0.10)] text-red",
} as const;
export type PillTone = keyof typeof TONES;

export function Pill({
  tone = "neutral",
  children,
  className = "",
}: {
  tone?: PillTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`mono inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs whitespace-nowrap ${TONES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Dot({ tone = "green" }: { tone?: "green" | "amber" | "red" | "neutral" }) {
  const c = { green: "bg-green", amber: "bg-amber", red: "bg-red", neutral: "bg-faint" }[tone];
  return <span aria-hidden="true" className={`inline-block size-1.5 rounded-full ${c}`} />;
}
