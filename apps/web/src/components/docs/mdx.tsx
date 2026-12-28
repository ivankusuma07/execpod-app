import type { MDXComponents } from "mdx/types";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { env } from "@/lib/env";

const slug = (children: unknown) =>
  String(Array.isArray(children) ? children.join("") : children)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

/** Placeholders in docs code, filled from this build's network so examples can be copied as they are. */
const PLACEHOLDERS: Record<string, string> = {
  "%API_URL%": env.apiBaseUrl,
  "%CHAIN_ID%": String(env.chainId),
  "%RPC_URL%": env.rpcUrl,
  "%REGISTRY%": env.registry ?? "<REGISTRY>",
};
const fill = (children: ReactNode) =>
  typeof children === "string" ? children.replace(/%[A-Z_]+%/g, (k) => PLACEHOLDERS[k] ?? k) : children;

/** Content that only applies to the testnet site (faucets). */
export function TestnetOnly({ children }: { children: ReactNode }) {
  return env.isTestnet ? <>{children}</> : null;
}

/** Typography for MDX pages, matching the docs design reference. */
export const docsComponents: MDXComponents = {
  h1: (p) => <h1 className="h-display m-0 mb-4 text-[clamp(36px,4vw,48px)] leading-[1.05]" {...p} />,
  h2: ({ children, ...p }) => (
    <h2
      id={slug(children)}
      className="h-display mt-12 mb-3.5 scroll-mt-24 text-[28px] tracking-[-0.01em]"
      {...p}
    >
      {children}
    </h2>
  ),
  h3: ({ children, ...p }) => (
    <h3 id={slug(children)} className="mt-8 mb-3 scroll-mt-24 text-lg font-semibold" {...p}>
      {children}
    </h3>
  ),
  p: (p) => <p className="mt-0 mb-4 text-base leading-[1.7] text-ink-soft" {...p} />,
  ul: (p) => (
    <ul className="mt-0 mb-4 list-disc space-y-1.5 pl-5 text-base leading-[1.7] text-ink-soft" {...p} />
  ),
  ol: (p) => (
    <ol className="mt-0 mb-4 list-decimal space-y-1.5 pl-5 text-base leading-[1.7] text-ink-soft" {...p} />
  ),
  a: ({ href = "", ...p }: ComponentProps<"a">) =>
    href.startsWith("/") || href.startsWith("#") ? (
      <Link href={href} className="text-green-ink underline underline-offset-2" {...p} />
    ) : (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-green-ink underline underline-offset-2"
        {...p}
      />
    ),
  code: ({ children, ...p }) => (
    <code className="mono rounded bg-wash px-1.5 py-0.5 text-[0.88em] text-ink" {...p}>
      {fill(children)}
    </code>
  ),
  pre: ({ children, ...p }) => (
    <div className="cut-s mb-5 bg-line p-px">
      <pre
        className="cut-s mono overflow-x-auto bg-page px-5 py-4.5 text-[13px] leading-[1.7] [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-[13px]"
        {...p}
      >
        {children}
      </pre>
    </div>
  ),
  table: (p) => (
    <div className="cut-s mb-6 bg-line p-px">
      <div className="cut-s overflow-x-auto bg-surface">
        <table className="dt text-sm [&_td]:whitespace-normal" {...p} />
      </div>
    </div>
  ),
  blockquote: (p) => (
    <blockquote
      className="mx-0 mt-0 mb-5 border-l-[3px] border-green bg-green-wash px-5 py-4 text-[15px] leading-relaxed [&_p]:m-0"
      {...p}
    />
  ),
  hr: () => <hr className="my-10 border-line" />,
};

/** The public contact from this build's settings, for legal and security messages. */
export function Contact() {
  const links = [
    ...(env.telegramUrl ? [{ href: env.telegramUrl, label: "Telegram" }] : []),
    ...(env.xUrl ? [{ href: env.xUrl, label: "X" }] : []),
  ];
  if (!links.length) return <>[CONTACT] (not set yet)</>;
  return (
    <>
      {links.map((l, i) => (
        <span key={l.label}>
          {i > 0 ? " or " : ""}
          <a href={l.href} target="_blank" rel="noopener noreferrer" className="text-green-ink underline">
            {l.label}
          </a>
        </span>
      ))}
    </>
  );
}
