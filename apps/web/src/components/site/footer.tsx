import Image from "next/image";
import Link from "next/link";
import { env, explorerUrl } from "@/lib/env";

export function Footer() {
  const blockscout = (env.registry && explorerUrl("address", env.registry)) || env.blockscoutUrl;
  const links: { href: string; label: string; external?: boolean }[] = [
    ...(env.xUrl ? [{ href: env.xUrl, label: "X", external: true }] : []),
    { href: "/docs", label: "Docs" },
    ...(env.telegramUrl ? [{ href: env.telegramUrl, label: "Telegram", external: true }] : []),
    { href: blockscout, label: "Blockscout", external: true },
    { href: "/terms", label: "Terms" },
    { href: "/acceptable-use", label: "Acceptable use" },
  ];
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-4 px-6 py-7 text-[13px] text-muted">
        <div className="flex items-center gap-2.5">
          <Image src="/logo-mark.svg" alt="" width={20} height={20} unoptimized />
          <span className="mono">
            {env.token && env.tokenSymbol ? `ExecPod ($${env.tokenSymbol})` : "ExecPod"} · Robinhood Chain
          </span>
        </div>
        <div className="flex flex-wrap gap-5">
          {links.map((l) =>
            l.external ? (
              <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer" className="text-muted">
                {l.label}
              </a>
            ) : (
              <Link key={l.label} href={l.href} className="text-muted">
                {l.label}
              </Link>
            ),
          )}
        </div>
      </div>
    </footer>
  );
}
