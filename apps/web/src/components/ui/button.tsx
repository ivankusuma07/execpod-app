import Link from "next/link";
import { prefetchFor } from "@/lib/prefetch";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

const BASE =
  "inline-flex items-center justify-center gap-2 rounded-md text-[15px] transition-colors disabled:cursor-not-allowed disabled:opacity-55 min-h-11";
const VARIANTS = {
  primary: "bg-green px-5 py-3 font-semibold text-ink hover:bg-green-hover hover:text-ink",
  ghost:
    "border border-line bg-surface px-4 py-2.5 font-medium text-ink hover:border-line-strong hover:text-ink",
  quiet: "border border-line px-5 py-3 text-muted hover:border-line-strong hover:text-ink",
} as const;
type Variant = keyof typeof VARIANTS;

export function Button({
  variant = "primary",
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type="button" className={`${BASE} ${VARIANTS[variant]} ${className}`} {...rest} />;
}

export function LinkButton({
  href,
  variant = "primary",
  className = "",
  children,
  ...rest
}: { href: string; variant?: Variant; children: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const cls = `${BASE} ${VARIANTS[variant]} ${className}`;
  if (/^https?:/.test(href))
    return (
      <a href={href} className={cls} target="_blank" rel="noopener noreferrer" {...rest}>
        {children}
      </a>
    );
  return (
    <Link href={href} prefetch={prefetchFor(href)} className={cls} {...rest}>
      {children}
    </Link>
  );
}
