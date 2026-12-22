import type { HTMLAttributes, ReactNode } from "react";

const TONES = {
  default: "bg-line",
  green: "bg-green",
  amber: "bg-amber-line",
  red: "bg-red-line",
} as const;

/**
 * Cut-corner card: a 1px outer layer in the border colour and a clipped inner panel. Use this
 * instead of `border` so the chamfered corners keep their outline.
 */
export function Frame({
  children,
  tone = "default",
  size = "md",
  className = "",
  outerClassName = "",
  ...rest
}: {
  children: ReactNode;
  tone?: keyof typeof TONES;
  size?: "md" | "sm";
  className?: string;
  outerClassName?: string;
} & HTMLAttributes<HTMLDivElement>) {
  const cut = size === "sm" ? "cut-s" : "cut";
  return (
    <div className={`${cut} ${TONES[tone]} p-px ${outerClassName}`}>
      <div className={`${cut} h-full bg-surface ${className}`} {...rest}>
        {children}
      </div>
    </div>
  );
}

export function PanelHeader({ title, aside }: { title: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line px-6 py-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {aside}
    </div>
  );
}
